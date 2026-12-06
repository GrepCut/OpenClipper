#[cfg(windows)]
pub(crate) fn is_packaged() -> bool {
    use windows::Win32::Foundation::{APPMODEL_ERROR_NO_PACKAGE, ERROR_INSUFFICIENT_BUFFER};
    use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;

    let mut length = 0;
    // A missing buffer makes Windows report whether the process has a package identity.
    match unsafe { GetCurrentPackageFullName(&mut length, None) } {
        ERROR_INSUFFICIENT_BUFFER => true,
        APPMODEL_ERROR_NO_PACKAGE => false,
        error => {
            log::warn!("Could not determine Windows package identity: {error:?}");
            false
        }
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn is_packaged() -> bool {
    if cfg!(feature = "mas") {
        return true;
    }

    if std::env::var_os("APP_SANDBOX_CONTAINER_ID").is_some() {
        return true;
    }

    if let Ok(exe) = std::env::current_exe() {
        // Open Clipper.app/Contents/MacOS/open-clipper -> Contents/_MASReceipt/receipt
        if let Some(contents_dir) = exe.parent().and_then(|dir| dir.parent()) {
            if contents_dir.join("_MASReceipt").join("receipt").is_file() {
                return true;
            }
        }
    }

    false
}

#[cfg(not(any(windows, target_os = "macos")))]
pub(crate) fn is_packaged() -> bool {
    cfg!(feature = "mas")
}

pub(crate) fn store_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "the App Store"
    } else if cfg!(windows) {
        "Microsoft Store"
    } else {
        "the application store"
    }
}
