package io.github.r31l4nd.burrow;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/**
 * Another app's files, slow to say what they are (a cloud app fetching them): its details take
 * DELAY_MS. In the test package, so to the app it is another app's provider (DeviceTest t3c).
 * Java: the test package's own process (where a provider runs) has no Kotlin library.
 */
public class SlowProvider extends ContentProvider {
    public static final String AUTHORITY = "io.github.r31l4nd.burrow.test.slow";
    public static final long DELAY_MS = 5000L;
    private static final byte[] CONTENT = "slow share\n".getBytes(StandardCharsets.UTF_8);

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        try {
            Thread.sleep(DELAY_MS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        MatrixCursor c = new MatrixCursor(new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
        String name = uri.getLastPathSegment();
        c.addRow(new Object[] {name != null ? name : "slow.txt", (long) CONTENT.length});
        return c;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws java.io.FileNotFoundException {
        File f = new File(getContext().getCacheDir(), "slow-share.txt");
        try (FileOutputStream out = new FileOutputStream(f)) {
            out.write(CONTENT);
        } catch (IOException e) {
            throw new java.io.FileNotFoundException(e.getMessage());
        }
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public String getType(Uri uri) {
        return "text/plain";
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] args) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] args) {
        return 0;
    }
}
