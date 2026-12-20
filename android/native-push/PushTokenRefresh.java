package com.matheuscamacho.uniflow;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

import com.google.firebase.messaging.FirebaseMessaging;

public final class PushTokenRefresh extends JobService {
    static void schedule(Context context) {
        JobInfo job = new JobInfo.Builder(919017, new ComponentName(context, PushTokenRefresh.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
            .build();
        context.getSystemService(JobScheduler.class).schedule(job);
    }

    @Override
    public boolean onStartJob(JobParameters job) {
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(result -> {
            if (!result.isSuccessful()) {
                jobFinished(job, true);
                return;
            }
            new Thread(() -> {
                boolean retry = false;
                try {
                    AndroidPushClient.updateToken(this, result.getResult());
                } catch (Exception error) {
                    retry = true;
                }
                jobFinished(job, retry);
            }, "uniflow-push-refresh").start();
        });
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters job) {
        return true;
    }
}
