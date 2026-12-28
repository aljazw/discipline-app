package org.maplibre.reactnative.location.engine;

import android.content.Context;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Log;

import java.io.File;
import java.io.FileWriter;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * What the map and its GPS did, kept on the phone so a problem out at sea can be
 * looked into later. Never contains a position. The user shares it by hand.
 */
public final class MapLog {
    private static final long MAX_BYTES = 200_000;
    private static Handler writer;

    private MapLog() { }

    public static synchronized void add(Context context, String message) {
        Log.i("MapLog", message);
        if (writer == null) {
            HandlerThread thread = new HandlerThread("map-log");
            thread.start();
            writer = new Handler(thread.getLooper());
        }
        File file = file(context);
        Date now = new Date();
        writer.post(() -> {
            try {
                if (file.length() > MAX_BYTES) keepNewestHalf(file);
                try (FileWriter out = new FileWriter(file, true)) {
                    out.write(new SimpleDateFormat("MM-dd HH:mm:ss", Locale.US).format(now) + "  " + message + "\n");
                }
            } catch (Exception e) {
                Log.w("MapLog", "not written", e);
            }
        });
    }

    /** The app is crashing: written at once, since nothing runs after this. */
    public static void crash(Context context, Throwable error) {
        try (FileWriter out = new FileWriter(file(context), true)) {
            out.write(new SimpleDateFormat("MM-dd HH:mm:ss", Locale.US).format(new Date())
                + "  APP CRASHED: " + Log.getStackTraceString(error) + "\n");
        } catch (Throwable ignored) { }
    }

    public static String read(Context context) {
        try {
            File file = file(context);
            return file.exists() ? new String(readFrom(file, 0), StandardCharsets.UTF_8) : "";
        } catch (Exception e) {
            return "Log could not be read: " + e;
        }
    }

    private static File file(Context context) {
        return new File(context.getFilesDir(), "map-log.txt");
    }

    private static void keepNewestHalf(File file) throws Exception {
        byte[] newest = readFrom(file, file.length() - MAX_BYTES / 2);
        try (java.io.FileOutputStream out = new java.io.FileOutputStream(file)) {
            out.write(newest);
        }
    }

    private static byte[] readFrom(File file, long start) throws Exception {
        try (RandomAccessFile in = new RandomAccessFile(file, "r")) {
            in.seek(Math.max(0, start));
            byte[] bytes = new byte[(int) (in.length() - in.getFilePointer())];
            in.readFully(bytes);
            return bytes;
        }
    }
}
