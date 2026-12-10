package com.family.ledger;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Bundle;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final int MIC_PERMISSION_REQUEST = 2001;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestMicPermission();
    }

    /**
     * 进入应用即申请麦克风权限。
     * Capacitor 的 WebView 在 getUserMedia 时也会请求权限，但如果用户此前拒绝过，
     * 再次请求会被系统直接拒绝而不再弹窗（表现为 permission denied）。
     * 这里在应用启动、用户尚未点击录音时先申请一次，配合前端的友好提示，
     * 让父母有机会在设置里重新授权。
     */
    private void requestMicPermission() {
        boolean granted = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;
        if (!granted) {
            ActivityCompat.requestPermissions(
                    this,
                    new String[]{Manifest.permission.RECORD_AUDIO, Manifest.permission.MODIFY_AUDIO_SETTINGS},
                    MIC_PERMISSION_REQUEST);
        }
    }
}
