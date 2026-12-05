/// Shared entry point for desktop (main.rs) and mobile (iOS/Android) builds.
/// The UI is the regular Vault web client built in "native" mode: on first start the user
/// enters the server address (e.g. 192.168.1.10 → http://192.168.1.10:5141) and logs in;
/// the session is kept as a bearer token on the device.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Opens external links and export downloads in the system browser.
        .plugin(tauri_plugin_opener::init())
        .run(tauri::generate_context!())
        .expect("error while running the Vault app");
}
