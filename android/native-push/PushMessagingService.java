package com.matheuscamacho.uniflow;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.os.Build;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

public final class PushMessagingService extends FirebaseMessagingService {
    private static final String CHANNEL = "uniflow_reminders";

    @Override
    public void onNewToken(String token) {
        PushTokenRefresh.schedule(this);
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        String id = message.getData().get("id");
        String kind = message.getData().get("kind");
        if (id == null || !id.matches("[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}") || kind == null) return;

        String text;
        switch (kind) {
            case "test": text = "Teste de notificação do UniFlow."; break;
            case "event": text = "Você tem um compromisso na agenda."; break;
            case "task": text = "Confira o prazo de uma tarefa."; break;
            default: return;
        }

        NotificationManager manager = getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return;
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Lembretes do UniFlow", NotificationManager.IMPORTANCE_DEFAULT));
            builder = new Notification.Builder(this, CHANNEL);
        } else {
            builder = new Notification.Builder(this).setDefaults(Notification.DEFAULT_ALL);
        }
        PendingIntent open = PendingIntent.getActivity(this, 0, AndroidPushClient.openNotice(this, id),
            PendingIntent.FLAG_IMMUTABLE);
        manager.notify(id, 0, builder.setContentTitle("UniFlow")
            .setContentText(text)
            .setSmallIcon(R.drawable.uniflow_push_icon)
            .setContentIntent(open)
            .setAutoCancel(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .build());
    }
}
