import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const project = new URL("../src-tauri/gen/android/", import.meta.url);
const resources = new URL("app/src/main/res/", project);
const icons = new URL("../src-tauri/icons/android/", import.meta.url);
const densities = ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"];

for (const density of densities) {
  const folder = `mipmap-${density}/`;
  const source = new URL(`${folder}ic_launcher.png`, icons);
  const destination = new URL(folder, resources);
  await mkdir(destination, { recursive: true });
  await copyFile(source, new URL("ic_launcher.png", destination));
  await copyFile(source, new URL("pilot_launcher_foreground.png", destination));
}

const adaptive = new URL("mipmap-anydpi-v26/", resources);
await mkdir(adaptive, { recursive: true });
await writeFile(new URL("ic_launcher.xml", adaptive), `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@android:color/white" />
    <foreground android:drawable="@mipmap/pilot_launcher_foreground" />
</adaptive-icon>
`);

const manifestFile = new URL("app/src/main/AndroidManifest.xml", project);
const manifest = await readFile(manifestFile, "utf8");
const launcherIcon = 'android:icon="@mipmap/ic_launcher"';
const networkConfig = 'android:networkSecurityConfig="@xml/pilot_network_security"';
const readyManifest = manifest
  .replace(/<application\b[^>]*>/, application => application.includes("android:networkSecurityConfig=")
    ? application
    : application.replace("<application", `<application\n        ${networkConfig}`))
  .replace(/<application\b[^>]*>/, application => application.includes("android:roundIcon=")
    ? application
    : application.replace(launcherIcon, `${launcherIcon}\n        android:roundIcon="@mipmap/ic_launcher"`))
  .replace(/<activity\b[^>]*android:name="\.MainActivity"[^>]*>/, activity => activity.includes("android:icon=")
    ? activity
    : activity.replace('android:name=".MainActivity"', `android:name=".MainActivity"\n            ${launcherIcon}`))
  .replace(/<activity\b[^>]*android:name="\.MainActivity"[^>]*>/, activity =>
    activity.replace(/\s+android:windowSoftInputMode="[^"]*"/, "")
      .replace('android:name=".MainActivity"', 'android:name=".MainActivity"\n            android:windowSoftInputMode="adjustResize"'));
if (readyManifest !== manifest) await writeFile(manifestFile, readyManifest);

const xml = new URL("xml/", resources);
await mkdir(xml, { recursive: true });
await writeFile(new URL("pilot_network_security.xml", xml), `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="false" />
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">127.0.0.1</domain>
    </domain-config>
</network-security-config>
`);

const gradleFile = new URL("app/build.gradle.kts", project);
const initialGradle = await readFile(gradleFile, "utf8");
let gradle = initialGradle;
if (!gradle.includes("jniLibs.useLegacyPackaging")) {
  const configured = gradle.replace(/^android \{/m, "android {\n    packaging.jniLibs.useLegacyPackaging = true");
  if (configured === gradle) throw new Error("Android Gradle template has changed");
  gradle = configured;
}
// JavaMail and its activation library ship identical license resources.
if (!gradle.includes('"META-INF/NOTICE.md"')) {
  gradle = gradle.replace(/^android \{/m, 'android {\n    packaging.resources.pickFirsts += setOf("META-INF/LICENSE.md", "META-INF/NOTICE.md")');
}
if (gradle !== initialGradle) await writeFile(gradleFile, gradle);

// Tauri's Android PluginManager creates a Jackson ObjectMapper during Activity
// startup. Android's Class.getEnumConstants reflects on these enum methods.
await writeFile(new URL("app/proguard-pilotthu.pro", project), `-keepclassmembers enum com.fasterxml.jackson.** {
    public static **[] values();
    public static ** valueOf(java.lang.String);
}
`);

const propertiesFile = new URL("gradle.properties", project);
const properties = await readFile(propertiesFile, "utf8");
if (!/^android\.useAndroidX=true$/m.test(properties)) {
  await writeFile(propertiesFile, properties.replace(/^android\.useAndroidX=.*\r?\n?/gm, "").trimEnd() + "\nandroid.useAndroidX=true\n");
}


// Remove generated r5 inputs when reusing an existing Android checkout.
await rm(new URL("app/src/main/assets/pilot_runtime/", project), { recursive: true, force: true });
const notices = new URL("app/src/main/assets/pilot_notices/", project);
await rm(notices, { recursive: true, force: true });
await mkdir(notices, { recursive: true });
for (const [name, source] of Object.entries({
  "PilotTHU.md": "NOTICE.md",
  "OneTHU.txt": "LICENSES/OneTHU-Noncommercial.txt",
  "THU-Info.txt": "LICENSES/THU-Info.txt",
  "Campus-SDK.txt": "server/sdk/THIRD_PARTY_NOTICES.txt",
  "buffer.txt": "node_modules/buffer/LICENSE",
  "path-browserify.txt": "node_modules/path-browserify/LICENSE",
  "noble-hashes.txt": "node_modules/@noble/hashes/LICENSE",
})) {
  await copyFile(new URL("../" + source, import.meta.url), new URL(name, notices));
}
for (const abi of ["arm64-v8a", "x86_64"]) {
  for (const file of ["libnode.so", "libpilot_node.so", "libc++_shared.so"]) {
    await rm(new URL(`app/src/main/jniLibs/${abi}/${file}`, project), { force: true });
  }
}
