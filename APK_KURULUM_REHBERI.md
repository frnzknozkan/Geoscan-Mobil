# GeoScan Saha Analiz — Android APK Kurulum ve Derleme Rehberi

GeoScan şu anda **üç farklı yöntemle** Android telefonda uygulama olarak kurulabilir.

> **Önemli Not:** GeoScan'in canlı web ortamında Android SDK / Gradle bulunmadığı için `.apk` dosyası doğrudan burada derlenemez; ancak **gerçek donanım manyetometresi (`Sensor.TYPE_MAGNETIC_FIELD`) köprüsü**, GPS izinleri, uygulama ikonu ve otomatik GitHub Actions derleme hattı proje içine eksiksiz olarak eklenmiştir.

---

## Yöntem 1 — Gerçek Native `.apk` (Önerilen · Android Studio Gerekmez)

Bu yöntem telefonun **ham 3-eksen manyetometresini Chrome flag ayarı gerekmeden doğrudan Android `SensorManager` üzerinden çalıştırır**.

1. Uygulamayı veya kaynak kod ZIP paketini (`Kaynak Kodu ZIP İndir`) bir **GitHub** deposuna yükleyin (`.github/workflows/build-android-apk.yml`, `capacitor.config.ts` ve `android-native/MainActivity.java` dosyaları dahil olmalı).
2. GitHub deponuzda **Actions** sekmesini açın.
3. Sol menüden **Build GeoScan Android APK** iş akışını seçip **Run workflow** butonuna basın (veya `main` dalına push attığınızda otomatik başlar).
4. Derleme bittiğinde (~2–4 dakika) en alttaki **Artifacts → GeoScan-Saha-Analiz-APK** bağlantısından `GeoScan-Saha-Analiz.apk` dosyasını indirin ve telefonunuza kurun.

---

## Yöntem 2 — Kendi Bilgisayarınızda Android Studio ile APK Derleme

```bash
npm install
npm run build
npm install --no-save @capacitor/core@6 @capacitor/cli@6 @capacitor/android@6
npx cap add android
cp android-native/MainActivity.java android/app/src/main/java/com/geoscan/saha/MainActivity.java
npx cap sync android
npx cap open android
```

Android Studio açıldığında **Build → Build Bundle(s) / APK(s) → Build APK(s)** menüsünü seçin. Ayrıca `android/app/src/main/AndroidManifest.xml` dosyasına şu izinleri ekleyin:

```xml
<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
<uses-permission android:name="android.permission.HIGH_SAMPLING_RATE_SENSORS" />
```

---

## Yöntem 3 — Hızlı Kurulum (PWA / PWABuilder)

- **Anında telefon uygulaması (10 saniye):** GeoScan'i Android Chrome'da açın → sağ üst **⋮** → **Uygulamayı yükle / Ana ekrana ekle**. Çevrimdışı çalışma, tam ekran ve GeoScan ikonu ile hemen kurulur.
- **PWABuilder APK:** Yayınlanmış `https://...` GeoScan adresinizi `https://www.pwabuilder.com` sitesine girip **Package for Stores → Android** seçeneği ile TWA `.apk` paketi indirebilirsiniz.
