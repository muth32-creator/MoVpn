import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.orbitvpn.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.orbitvpn.app"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Signed with the debug key so the APK installs straight away on your own phone.
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        // The WireGuard library uses newer Java APIs; this makes them work on older Android versions.
        isCoreLibraryDesugaringEnabled = true
    }

    // The interface is shared with the Windows app: it lives in ../../ui/www and is packed into the APK as assets/www.
    sourceSets {
        getByName("main") {
            assets.srcDirs("../../ui")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    // Official WireGuard engine for Android (same one the WireGuard app uses).
    // (If a build ever fails on this line, 1.0.20230706 is the previous well-known version.)
    implementation("com.wireguard.android:tunnel:1.0.20260102")
    // Google's QR code scanner (no camera permission needed).
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.0.4")
}
