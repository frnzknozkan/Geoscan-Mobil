package com.geoscan.saha;

import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import java.util.Locale;

/**
 * Native Android hardware magnetometer bridge for GeoScan Saha Analiz.
 * Exposes window.GeoScanAndroidMag to the WebView so Sensor.TYPE_MAGNETIC_FIELD
 * works directly in the APK with zero Chrome flags required.
 */
public class MainActivity extends BridgeActivity implements SensorEventListener {
  private SensorManager sensorManager;
  private Sensor magSensor;
  private final Handler mainHandler = new Handler(Looper.getMainLooper());
  private boolean listening = false;
  private boolean bridgeAttached = false;
  private long lastEmitMs = 0L;

  @Override
  public void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
    if (sensorManager != null) {
      magSensor = sensorManager.getDefaultSensor(Sensor.TYPE_MAGNETIC_FIELD);
    }
    attachMagnetometerBridge();
  }

  @Override
  public void onStart() {
    super.onStart();
    attachMagnetometerBridge();
  }

  private void attachMagnetometerBridge() {
    if (bridgeAttached || this.bridge == null) return;
    WebView webView = this.bridge.getWebView();
    if (webView == null) return;
    webView.addJavascriptInterface(new MagnetometerJsBridge(), "GeoScanAndroidMag");
    bridgeAttached = true;
    webView.reload();
  }

  private synchronized void startMagSensor() {
    if (sensorManager == null || magSensor == null || listening) return;
    listening = sensorManager.registerListener(this, magSensor, SensorManager.SENSOR_DELAY_UI);
  }

  private synchronized void stopMagSensor() {
    if (sensorManager == null || !listening) return;
    sensorManager.unregisterListener(this);
    listening = false;
  }

  @Override
  public void onPause() {
    super.onPause();
    stopMagSensor();
  }

  @Override
  public void onDestroy() {
    stopMagSensor();
    super.onDestroy();
  }

  @Override
  public void onSensorChanged(SensorEvent event) {
    if (event.sensor.getType() != Sensor.TYPE_MAGNETIC_FIELD) return;
    long now = System.currentTimeMillis();
    // Cap bridge updates at ~12 Hz to keep UI responsive and save battery
    if (now - lastEmitMs < 80L) return;
    lastEmitMs = now;

    final float bx = event.values[0];
    final float by = event.values[1];
    final float bz = event.values[2];
    if (!Float.isFinite(bx) || !Float.isFinite(by) || !Float.isFinite(bz)) return;

    final String js = String.format(
      Locale.US,
      "window.__geoscanMagReading && window.__geoscanMagReading(%.4f, %.4f, %.4f);",
      bx, by, bz
    );
    mainHandler.post(() -> {
      if (this.bridge != null && this.bridge.getWebView() != null) {
        this.bridge.getWebView().evaluateJavascript(js, null);
      }
    });
  }

  @Override
  public void onAccuracyChanged(Sensor sensor, int accuracy) {
    if (sensor.getType() != Sensor.TYPE_MAGNETIC_FIELD) return;
    final String js = "window.__geoscanMagAccuracy && window.__geoscanMagAccuracy(" + accuracy + ");";
    mainHandler.post(() -> {
      if (this.bridge != null && this.bridge.getWebView() != null) {
        this.bridge.getWebView().evaluateJavascript(js, null);
      }
    });
  }

  private class MagnetometerJsBridge {
    @JavascriptInterface
    public boolean isAvailable() {
      return magSensor != null;
    }

    @JavascriptInterface
    public String getSensorName() {
      return magSensor != null ? magSensor.getName() : "";
    }

    @JavascriptInterface
    public boolean start() {
      if (magSensor == null) return false;
      mainHandler.post(() -> startMagSensor());
      return true;
    }

    @JavascriptInterface
    public void stop() {
      mainHandler.post(() -> stopMagSensor());
    }
  }
}
