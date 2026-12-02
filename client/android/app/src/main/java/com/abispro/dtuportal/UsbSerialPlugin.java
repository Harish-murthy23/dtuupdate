package com.abispro.dtuportal;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbManager;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;

import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.hoho.android.usbserial.driver.UsbSerialDriver;
import com.hoho.android.usbserial.driver.UsbSerialPort;
import com.hoho.android.usbserial.driver.UsbSerialProber;
import com.hoho.android.usbserial.util.SerialInputOutputManager;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

/**
 * USB serial access for the DTU portal, using Android's USB host API through
 * usb-serial-for-android (FTDI, CH340, CP210x, PL2303, CDC-ACM). One port is open at a time.
 *
 * Events: "data" {data: base64}, "error" {message}, "attached" {deviceId}, "detached" {deviceId}.
 */
@CapacitorPlugin(name = "UsbSerial")
public class UsbSerialPlugin extends Plugin implements SerialInputOutputManager.Listener {

    private static final String ACTION_USB_PERMISSION = "com.abispro.dtuportal.USB_PERMISSION";
    private static final int WRITE_TIMEOUT_MS = 2000;

    private UsbManager usbManager;
    private UsbSerialPort openPort;
    private UsbDeviceConnection openConnection;
    private SerialInputOutputManager ioManager;
    private int openDeviceId = -1;
    private PluginCall pendingPermissionCall;

    private final BroadcastReceiver usbReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            String action = intent.getAction();
            UsbDevice device = intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);

            if (ACTION_USB_PERMISSION.equals(action)) {
                PluginCall call = pendingPermissionCall;
                pendingPermissionCall = null;
                if (call != null) {
                    boolean granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false);
                    JSObject result = new JSObject();
                    result.put("granted", granted);
                    call.resolve(result);
                }
                return;
            }

            if (device == null) {
                return;
            }

            JSObject event = new JSObject();
            event.put("deviceId", device.getDeviceId());

            if (UsbManager.ACTION_USB_DEVICE_ATTACHED.equals(action)) {
                notifyListeners("attached", event);
            } else if (UsbManager.ACTION_USB_DEVICE_DETACHED.equals(action)) {
                if (device.getDeviceId() == openDeviceId) {
                    closePort();
                    JSObject error = new JSObject();
                    error.put("message", "The USB serial adapter was disconnected.");
                    notifyListeners("error", error);
                }
                notifyListeners("detached", event);
            }
        }
    };

    @Override
    public void load() {
        usbManager = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);

        IntentFilter filter = new IntentFilter();
        filter.addAction(ACTION_USB_PERMISSION);
        filter.addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED);
        filter.addAction(UsbManager.ACTION_USB_DEVICE_DETACHED);
        ContextCompat.registerReceiver(getContext(), usbReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        closePort();
        try {
            getContext().unregisterReceiver(usbReceiver);
        } catch (IllegalArgumentException ignored) {
            // Already unregistered.
        }
    }

    private UsbSerialDriver findDriver(int deviceId) {
        for (UsbDevice device : usbManager.getDeviceList().values()) {
            if (device.getDeviceId() == deviceId) {
                return UsbSerialProber.getDefaultProber().probeDevice(device);
            }
        }
        return null;
    }

    @PluginMethod
    public void listDevices(PluginCall call) {
        JSArray devices = new JSArray();
        for (UsbDevice device : usbManager.getDeviceList().values()) {
            if (UsbSerialProber.getDefaultProber().probeDevice(device) == null) {
                continue;
            }

            boolean hasPermission = usbManager.hasPermission(device);
            JSObject info = new JSObject();
            info.put("deviceId", device.getDeviceId());
            info.put("vendorId", device.getVendorId());
            info.put("productId", device.getProductId());
            info.put("productName", device.getProductName());
            info.put("hasPermission", hasPermission);
            if (hasPermission) {
                try {
                    info.put("serialNumber", device.getSerialNumber());
                } catch (SecurityException ignored) {
                    // Serial number needs permission on Android 10+.
                }
            }
            devices.put(info);
        }

        JSObject result = new JSObject();
        result.put("devices", devices);
        call.resolve(result);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        int deviceId = call.getInt("deviceId", -1);
        UsbSerialDriver driver = findDriver(deviceId);
        if (driver == null) {
            call.reject("USB serial adapter not found. Plug the DTU in with a USB OTG adapter.", "NotFoundError");
            return;
        }

        UsbDevice device = driver.getDevice();
        if (usbManager.hasPermission(device)) {
            JSObject result = new JSObject();
            result.put("granted", true);
            call.resolve(result);
            return;
        }

        if (pendingPermissionCall != null) {
            pendingPermissionCall.reject("Another USB permission request replaced this one.");
        }
        pendingPermissionCall = call;

        // Android 12+ requires an explicit mutability flag; the USB service fills in the extras.
        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0;
        Intent intent = new Intent(ACTION_USB_PERMISSION).setPackage(getContext().getPackageName());
        PendingIntent permissionIntent = PendingIntent.getBroadcast(getContext(), 0, intent, flags);
        usbManager.requestPermission(device, permissionIntent);
    }

    @PluginMethod
    public void open(PluginCall call) {
        int deviceId = call.getInt("deviceId", -1);
        int baudRate = call.getInt("baudRate", 115200);

        if (openPort != null) {
            call.reject("A USB serial port is already open.", "InvalidStateError");
            return;
        }

        UsbSerialDriver driver = findDriver(deviceId);
        if (driver == null) {
            call.reject("USB serial adapter not found. Plug the DTU in with a USB OTG adapter.", "NotFoundError");
            return;
        }

        UsbDeviceConnection connection = usbManager.openDevice(driver.getDevice());
        if (connection == null) {
            call.reject("USB permission was not granted for this adapter.", "SecurityError");
            return;
        }

        UsbSerialPort port = driver.getPorts().get(0);
        try {
            port.open(connection);
            port.setParameters(baudRate, 8, UsbSerialPort.STOPBITS_1, UsbSerialPort.PARITY_NONE);
            try {
                port.setDTR(true);
                port.setRTS(true);
            } catch (Exception ignored) {
                // Not every adapter supports modem control lines.
            }
        } catch (Exception e) {
            try {
                port.close();
            } catch (Exception ignored) {
                // Nothing to clean up.
            }
            connection.close();
            call.reject("Could not open the USB serial adapter: " + e.getMessage(), "NetworkError");
            return;
        }

        openPort = port;
        openConnection = connection;
        openDeviceId = deviceId;
        ioManager = new SerialInputOutputManager(port, this);
        ioManager.start();
        call.resolve();
    }

    @PluginMethod
    public void write(PluginCall call) {
        if (openPort == null) {
            call.reject("The USB serial port is not open.", "InvalidStateError");
            return;
        }

        try {
            byte[] data = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
            openPort.write(data, WRITE_TIMEOUT_MS);
            call.resolve();
        } catch (Exception e) {
            call.reject("Writing to the USB serial adapter failed: " + e.getMessage(), "NetworkError");
        }
    }

    @PluginMethod
    public void close(PluginCall call) {
        closePort();
        call.resolve();
    }

    private void closePort() {
        if (ioManager != null) {
            ioManager.setListener(null);
            ioManager.stop();
            ioManager = null;
        }
        if (openPort != null) {
            try {
                openPort.close();
            } catch (Exception ignored) {
                // Already closed or unplugged.
            }
            openPort = null;
        }
        if (openConnection != null) {
            openConnection.close();
            openConnection = null;
        }
        openDeviceId = -1;
    }

    @Override
    public void onNewData(byte[] data) {
        JSObject event = new JSObject();
        event.put("data", Base64.encodeToString(data, Base64.NO_WRAP));
        notifyListeners("data", event);
    }

    @Override
    public void onRunError(Exception e) {
        if (openPort == null) {
            return;
        }
        closePort();
        JSObject event = new JSObject();
        event.put("message", "USB serial connection lost: " + e.getMessage());
        notifyListeners("error", event);
    }

    /** Shares a text file (CSR, console log) through the Android share sheet: save to Files, Drive, Gmail... */
    @PluginMethod
    public void shareTextFile(PluginCall call) {
        byte[] bytes = call.getString("content", "").getBytes(StandardCharsets.UTF_8);
        shareBytes(call, call.getString("fileName", "export.txt"), bytes, call.getString("mimeType", "text/plain"));
    }

    /** Shares a binary file such as the installation report PDF; `data` is base64. */
    @PluginMethod
    public void shareBase64File(PluginCall call) {
        byte[] bytes;
        try {
            bytes = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            call.reject("The file data is not valid base64.");
            return;
        }
        shareBytes(call, call.getString("fileName", "export.bin"), bytes, call.getString("mimeType", "application/octet-stream"));
    }

    private void shareBytes(PluginCall call, String requestedName, byte[] bytes, String mimeType) {
        String fileName = requestedName.replaceAll("[^A-Za-z0-9._-]", "_");
        try {
            File dir = new File(getContext().getCacheDir(), "exports");
            if (!dir.exists() && !dir.mkdirs()) {
                throw new IllegalStateException("Cannot create export folder");
            }
            File file = new File(dir, fileName);
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(bytes);
            }

            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND)
                .setType(mimeType)
                .putExtra(Intent.EXTRA_STREAM, uri)
                .putExtra(Intent.EXTRA_SUBJECT, fileName)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, fileName);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not share the file: " + e.getMessage());
        }
    }

    /** Opens a link (e.g. the Gmail draft) in the matching app or the browser. */
    @PluginMethod
    public void openExternal(PluginCall call) {
        try {
            Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(call.getString("url", "")));
            view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(view);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not open the link: " + e.getMessage());
        }
    }
}
