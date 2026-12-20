package com.matheuscamacho.uniflow;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.widget.Toast;

import com.google.firebase.messaging.FirebaseMessaging;

public final class PushSetupActivity extends Activity {
    private static final int NOTIFICATION_PERMISSION = 1;
    private String pairingCode;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Uri target = getIntent().getData();
        String path = target == null ? null : target.getPath();
        if (!Intent.ACTION_VIEW.equals(getIntent().getAction()) || target == null ||
            !"uniflow".equals(target.getScheme()) || !"push".equals(target.getHost()) ||
            path == null || !path.matches("/[A-Za-z0-9_-]{43}")) {
            finish();
            return;
        }
        pairingCode = path.substring(1);
        if (state != null && state.getBoolean("awaitingPermission")) {
            awaitingPermission = true;
            return;
        }
        new AlertDialog.Builder(this)
            .setTitle("Notificações do UniFlow")
            .setMessage("Vincule este APK à sua conta para receber lembretes e avisos de teste.")
            .setPositiveButton("Vincular", (dialog, which) -> requestPermissionOrLink())
            .setNegativeButton("Cancelar", (dialog, which) -> finish())
            .setOnCancelListener(dialog -> finish())
            .show();
    }

    private boolean awaitingPermission;

    private void requestPermissionOrLink() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            awaitingPermission = true;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_PERMISSION);
        } else {
            link();
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        state.putBoolean("awaitingPermission", awaitingPermission);
        super.onSaveInstanceState(state);
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == NOTIFICATION_PERMISSION) {
            awaitingPermission = false;
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) link();
            else close("Permita as notificações do UniFlow nas configurações do Android.");
        }
    }

    private void link() {
        if (!getSystemService(NotificationManager.class).areNotificationsEnabled()) {
            close("Permita as notificações do UniFlow nas configurações do Android.");
            return;
        }
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(result -> {
            if (!result.isSuccessful()) {
                close("Não foi possível conectar os lembretes. Tente novamente.");
                return;
            }
            new Thread(() -> {
                try {
                    AndroidPushClient.register(getApplicationContext(), pairingCode, result.getResult());
                    runOnUiThread(() -> close("Notificações do UniFlow ativadas."));
                } catch (Exception error) {
                    runOnUiThread(() -> close("Não foi possível vincular. Gere um novo vínculo no UniFlow."));
                }
            }, "uniflow-push-pair").start();
        });
    }

    private void close(String message) {
        if (isFinishing() || isDestroyed()) return;
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
        startActivity(AndroidPushClient.openNotices(this));
        finish();
    }
}
