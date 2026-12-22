package com.matheuscamacho.uniflow;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.AtomicFile;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;

import javax.net.ssl.HttpsURLConnection;

final class AndroidPushClient {
    static final String ORIGIN = "https://uniflow-brown.vercel.app";

    static Intent openNotices(Context context) {
        return new Intent(Intent.ACTION_VIEW, Uri.parse(ORIGIN + "/notifications"), context, LauncherActivity.class);
    }

    static Intent openNotice(Context context, String id) {
        Intent intent = openNotices(context);
        return intent.setData(intent.getData().buildUpon().appendQueryParameter("notice", id).build());
    }

    static void register(Context context, String code, String token) throws Exception {
        JSONObject body = new JSONObject().put("pairing_code", code).put("fcm_token", token);
        HttpsURLConnection connection = request("POST", "/register", body);
        try {
            if (connection.getResponseCode() != 200) throw new IOException("Não foi possível concluir o vínculo.");
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream response = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[256];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    response.write(buffer, 0, count);
                    if (response.size() > 1024) throw new IOException("Resposta inesperada.");
                }
                String credential = new JSONObject(new String(response.toByteArray(), StandardCharsets.UTF_8))
                    .getString("credential");
                if (!credential.matches("[A-Za-z0-9_-]{43}")) throw new IOException("Resposta inesperada.");
                saveCredential(context, credential);
            }
        } finally {
            connection.disconnect();
        }
    }

    static void updateToken(Context context, String token) throws Exception {
        String credential;
        try {
            credential = new String(credentialFile(context).readFully(), StandardCharsets.UTF_8);
        } catch (FileNotFoundException missing) {
            return;
        }
        JSONObject body = new JSONObject().put("credential", credential).put("fcm_token", token);
        HttpsURLConnection connection = request("PUT", "/token", body);
        try {
            int status = connection.getResponseCode();
            if (status != 204 && status != 401) throw new IOException("Não foi possível atualizar o vínculo.");
        } finally {
            connection.disconnect();
        }
    }

    private static AtomicFile credentialFile(Context context) {
        return new AtomicFile(new File(context.getNoBackupFilesDir(), "uniflow-push-credential"));
    }

    private static synchronized void saveCredential(Context context, String credential) throws IOException {
        AtomicFile file = credentialFile(context);
        FileOutputStream output = file.startWrite();
        try {
            output.write(credential.getBytes(StandardCharsets.UTF_8));
            file.finishWrite(output);
        } catch (IOException error) {
            file.failWrite(output);
            throw error;
        }
    }

    private static HttpsURLConnection request(String method, String path, JSONObject body) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(ORIGIN + "/api/v1/notifications/push/native" + path)
            .openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(5000);
        connection.setReadTimeout(5000);
        connection.setRequestMethod(method);
        connection.setRequestProperty("Content-Type", "application/json");
        connection.setDoOutput(true);
        byte[] content = body.toString().getBytes(StandardCharsets.UTF_8);
        connection.setFixedLengthStreamingMode(content.length);
        try (OutputStream output = connection.getOutputStream()) {
            output.write(content);
        } catch (IOException error) {
            connection.disconnect();
            throw error;
        }
        return connection;
    }
}
