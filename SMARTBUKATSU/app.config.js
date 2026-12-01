// app.config.js（CJS版・.env.local対応）
const path = require("path");
const dotenvFlow = require("dotenv-flow");
const dotenvExpand = require("dotenv-expand");
const appJson = require("./app.json");
const { captureConfigEnabled, captureFirebaseConfig } = require("./src/config/captureEnvironment");
const { assertAdMobAgeTreatmentPatched } = require("./scripts/patchAdMobAgeTreatment.cjs");
const isCaptureConfig = captureConfigEnabled(process.env);
const captureSocialAuth = process.env.SMARTBUKATSU_CAPTURE_SOCIAL_AUTH === "1";
if (captureSocialAuth && !isCaptureConfig) throw new Error("Mock social auth requires local capture mode.");

const ADMOB_SAMPLE_ANDROID_APP_ID =
  "ca-app-pub-3940256099942544~3347511713";
const ADMOB_SAMPLE_IOS_APP_ID =
  "ca-app-pub-3940256099942544~1458002511";
const CONSENT_SDK_PROGUARD_RULE =
  "-keep class com.google.android.gms.internal.consent_sdk.** { *; }";
// Expo record options must remain readable after Android release optimization.
const EXPO_RECORD_FIELD_PROGUARD_RULE =
  "-keep @interface expo.modules.kotlin.records.Field { *; }";

if (!isCaptureConfig) dotenvExpand.expand(
  dotenvFlow.config({
    path: path.resolve(__dirname),
    default_node_env: "development",
  })
);

module.exports = ({ config }) => {
  // npm --ignore-scripts must not silently produce an unprotected native build.
  assertAdMobAgeTreatmentPatched();
  const androidMapsApiKey =
    !isCaptureConfig && (process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_API_KEY ||
    process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY);
  const iosMapsApiKey =
    !isCaptureConfig && (process.env.EXPO_PUBLIC_GOOGLE_MAPS_IOS_API_KEY ||
    process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY);
  const androidGoogleServicesFile = !isCaptureConfig && process.env.GOOGLE_SERVICES_JSON;
  const locationPermissionMessage =
    "場所検索とピン調整のために位置情報の利用を許可してください。";
  const expoPlugins = [...(appJson.expo.plugins || [])];
  const appVariant = process.env.APP_VARIANT || "production";
  const isDevelopmentBuild = appVariant === "development";
  const isProductionBuild = appVariant === "production";
  const socialAuthEnabledByDefault = isDevelopmentBuild || isProductionBuild;
  const socialAuthEnabled = !isCaptureConfig && (socialAuthEnabledByDefault ||
    process.env.EXPO_PUBLIC_SOCIAL_AUTH_TEST_ENABLED === "true");
  const googleWebClientId = process.env.EXPO_PUBLIC_AUTH_GOOGLE_WEB_CLIENT_ID;
  const googleIosClientId = process.env.EXPO_PUBLIC_AUTH_GOOGLE_IOS_CLIENT_ID;
  if (socialAuthEnabled) {
    expoPlugins.push("expo-apple-authentication");
    const iosClientSuffix = ".apps.googleusercontent.com";
    if (googleIosClientId?.endsWith(iosClientSuffix)) {
      const clientId = googleIosClientId.slice(0, -iosClientSuffix.length);
      expoPlugins.push(["@react-native-google-signin/google-signin", { iosUrlScheme: `com.googleusercontent.apps.${clientId}` }]);
    }
  }
  const scheme = isDevelopmentBuild ? "smartbukatsu-dev" : appJson.expo.scheme;
  const androidAppleReturnUri = socialAuthEnabled && (socialAuthEnabledByDefault ||
    process.env.EXPO_PUBLIC_ANDROID_APPLE_AUTH_TEST_ENABLED === "true")
    ? `${scheme}://apple-auth` : undefined;
  const androidAdMobAppId =
    (isCaptureConfig ? ADMOB_SAMPLE_ANDROID_APP_ID : process.env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID) ||
    (!isProductionBuild ? ADMOB_SAMPLE_ANDROID_APP_ID : null);
  const iosAdMobAppId =
    (isCaptureConfig ? ADMOB_SAMPLE_IOS_APP_ID : process.env.EXPO_PUBLIC_ADMOB_IOS_APP_ID) ||
    (!isProductionBuild ? ADMOB_SAMPLE_IOS_APP_ID : null);

  if (!androidAdMobAppId || !iosAdMobAppId) {
    throw new Error(
      "Production builds require EXPO_PUBLIC_ADMOB_ANDROID_APP_ID and EXPO_PUBLIC_ADMOB_IOS_APP_ID.",
    );
  }

  if (
    isProductionBuild &&
    process.env.EXPO_PUBLIC_ADMOB_USE_TEST_ADS !== "true"
  ) {
    const buildPlatform = process.env.EAS_BUILD_PLATFORM;
    const platforms = ["android", "ios"].includes(buildPlatform)
      ? [buildPlatform]
      : ["android", "ios"];
    for (const platform of platforms) {
      const variableName =
        `EXPO_PUBLIC_ADMOB_${platform.toUpperCase()}_BANNER_UNIT_ID`;
      const unitId = process.env[variableName] || "";
      if (
        !/^ca-app-pub-\d{16}\/\d{10}$/.test(unitId) ||
        unitId.startsWith("ca-app-pub-3940256099942544/")
      ) {
        throw new Error(
          `Production ads require a real banner ad unit ID in ${variableName}. Check the EAS production environment (use an ad unit ID with '/', not an app ID with '~').`,
        );
      }
    }
  }

  expoPlugins.push([
    "react-native-google-mobile-ads",
    {
      androidAppId: androidAdMobAppId,
      iosAppId: iosAdMobAppId,
      delayAppMeasurementInit: true,
    },
  ]);
  expoPlugins.push([
    "expo-build-properties",
    {
      android: {
        // SDK 54 supports this Kotlin/KSP pair and the ads SDK's 2.3 metadata.
        kotlinVersion: "2.2.20",
        enableMinifyInReleaseBuilds: true,
        enableShrinkResourcesInReleaseBuilds: true,
        extraProguardRules: [
          CONSENT_SDK_PROGUARD_RULE,
          EXPO_RECORD_FIELD_PROGUARD_RULE,
        ].join("\n"),
      },
    },
  ]);
  expoPlugins.push("./plugins/withAndroidR8Optimization");
  if (
    !expoPlugins.some((plugin) =>
      Array.isArray(plugin)
        ? plugin[0] === "expo-image-picker"
        : plugin === "expo-image-picker",
    )
  ) {
    expoPlugins.push([
      "expo-image-picker",
      {
        photosPermission:
          "日誌や予定に添付する画像を選択するため、写真へのアクセスを許可してください。",
        cameraPermission: false,
        microphonePermission: false,
      },
    ]);
  }
  if (
    !expoPlugins.some((plugin) =>
      Array.isArray(plugin) ? plugin[0] === "expo-av" : plugin === "expo-av",
    )
  ) {
    expoPlugins.push([
      "expo-av",
      {
        microphonePermission: false,
      },
    ]);
  }
  if (
    !expoPlugins.some((plugin) =>
      Array.isArray(plugin) ? plugin[0] === "expo-location" : plugin === "expo-location",
    )
  ) {
    expoPlugins.push([
      "expo-location",
      { locationWhenInUsePermission: locationPermissionMessage },
    ]);
  }
  if (
    !expoPlugins.some((plugin) =>
      Array.isArray(plugin)
        ? plugin[0] === "expo-notifications"
        : plugin === "expo-notifications",
    )
  ) {
    expoPlugins.push([
      "expo-notifications",
      {
        icon: "./assets/notification-icon.png",
        color: "#0077cc",
        defaultChannel: "smartbukatsu-notifications",
      },
    ]);
  }
  const iosConfig = {
    ...(appJson.expo.ios?.config || {}),
  };
  if (iosMapsApiKey) {
    iosConfig.googleMapsApiKey = iosMapsApiKey;
  }

  const androidConfig = {
    ...(appJson.expo.android?.config || {}),
  };
  if (androidMapsApiKey) {
    androidConfig.googleMaps = {
      ...(androidConfig.googleMaps || {}),
      apiKey: androidMapsApiKey,
    };
  }

  return {
    ...config,
    ...appJson.expo,

    name: isDevelopmentBuild ? "SMARTBUKATSU Dev" : appJson.expo.name,
    scheme,
    plugins: expoPlugins,
    ios: {
      ...(appJson.expo.ios || {}),
      ...(socialAuthEnabled ? { usesAppleSignIn: true } : {}),
      associatedDomains: [...new Set([...(appJson.expo.ios?.associatedDomains || []), "applinks:sharprise.jp"])],
      icon: isDevelopmentBuild
        ? "./assets/icon_ios_dev.png"
        : appJson.expo.ios?.icon,
      bundleIdentifier: isDevelopmentBuild
        ? "com.sharprise.smartbukatsu.dev"
        : appJson.expo.ios?.bundleIdentifier,
      config: iosConfig,
      infoPlist: {
        ...(appJson.expo.ios?.infoPlist || {}),
        NSLocationWhenInUseUsageDescription: locationPermissionMessage,
      },
    },
    android: {
      ...(appJson.expo.android || {}),
      intentFilters: [
        ...(appJson.expo.android?.intentFilters || []),
        {
          action: "VIEW",
          autoVerify: true,
          data: [
            { scheme: "https", host: "sharprise.jp", path: "/smartbukatsu/invite/" },
            { scheme: "https", host: "sharprise.jp", path: "/smartbukatsu/invite" },
          ],
          category: ["BROWSABLE", "DEFAULT"],
        },
      ],
      ...(androidGoogleServicesFile
        ? { googleServicesFile: androidGoogleServicesFile }
        : {}),
      icon: isDevelopmentBuild
        ? "./assets/icon_android_dev.png"
        : appJson.expo.android?.icon,
      adaptiveIcon: {
        ...(appJson.expo.android?.adaptiveIcon || {}),
        foregroundImage: isDevelopmentBuild
          ? "./assets/icon_android_dev.png"
          : appJson.expo.android?.adaptiveIcon?.foregroundImage,
      },
      package: isDevelopmentBuild
        ? "com.sharprise.smartbukatsu.dev"
        : appJson.expo.android?.package,
      config: androidConfig,
    },

    extra: {
      ...(config.extra || {}),
      ...(appJson.expo.extra || {}),
      socialAuth: { enabled: socialAuthEnabled, googleWebClientId, googleIosClientId, androidAppleReturnUri },

      firebaseApiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
      authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
      projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
      storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET,
      messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
      appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
      measurementId: process.env.EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID,

      ...(isCaptureConfig ? { ...captureFirebaseConfig(), captureMode: true, captureSocialAuth } : {}),

      eas: {
        projectId: "e741f7bd-7361-4112-aa43-06b192f2be13",
      },
    },
  };
};
