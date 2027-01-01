package com.medivault.family;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;

/**
 * Minimal zero-dependency ContentProvider exposing only files inside
 * getCacheDir()/shared/ and getCacheDir()/cam/ with canonical path guard.
 */
public class SharedFileProvider extends ContentProvider {
    public static final String AUTHORITY = "com.medivault.family.files";

    public static Uri uriForFile(String folder, String filename) {
        return new Uri.Builder()
                .scheme("content")
                .authority(AUTHORITY)
                .appendPath(folder)
                .appendPath(filename)
                .build();
    }

    private File resolveSafeFile(Uri uri) throws IOException {
        if (getContext() == null) throw new FileNotFoundException("No context");
        java.util.List<String> segs = uri.getPathSegments();
        if (segs == null || segs.size() != 2) throw new FileNotFoundException("Invalid path");
        String folder = segs.get(0);
        String name = segs.get(1);
        if (!"shared".equals(folder) && !"cam".equals(folder)) {
            throw new SecurityException("Disallowed folder");
        }
        File base = new File(getContext().getCacheDir(), folder).getCanonicalFile();
        File target = new File(base, name).getCanonicalFile();
        if (!target.getPath().startsWith(base.getPath() + File.separator)) {
            throw new SecurityException("Path traversal blocked");
        }
        return target;
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        try {
            File file = resolveSafeFile(uri);
            int pfdMode = ParcelFileDescriptor.MODE_READ_ONLY;
            if (mode != null && mode.contains("w")) {
                File parent = file.getParentFile();
                if (parent != null && !parent.exists()) parent.mkdirs();
                pfdMode = ParcelFileDescriptor.MODE_READ_WRITE
                        | ParcelFileDescriptor.MODE_CREATE
                        | ParcelFileDescriptor.MODE_TRUNCATE;
            }
            return ParcelFileDescriptor.open(file, pfdMode);
        } catch (IOException e) {
            throw new FileNotFoundException(e.getMessage());
        }
    }

    @Override
    public String getType(Uri uri) {
        String s = uri.toString().toLowerCase();
        if (s.endsWith(".jpg") || s.endsWith(".jpeg")) return "image/jpeg";
        if (s.endsWith(".png")) return "image/png";
        if (s.endsWith(".pdf")) return "application/pdf";
        if (s.endsWith(".json")) return "application/json";
        if (s.endsWith(".ics")) return "text/calendar";
        return "application/octet-stream";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        try {
            File file = resolveSafeFile(uri);
            String[] cols = projection != null ? projection : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
            MatrixCursor cursor = new MatrixCursor(cols, 1);
            Object[] row = new Object[cols.length];
            for (int i = 0; i < cols.length; i++) {
                if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) row[i] = file.getName();
                else if (OpenableColumns.SIZE.equals(cols[i])) row[i] = file.length();
            }
            cursor.addRow(row);
            return cursor;
        } catch (IOException e) {
            return null;
        }
    }

    @Override public Uri insert(Uri uri, ContentValues values) { return null; }
    @Override public int delete(Uri uri, String selection, String[] selectionArgs) { return 0; }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) { return 0; }
}
