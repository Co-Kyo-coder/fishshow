use crate::storage::Result;
use std::{fs, io::Write, path::{Path, PathBuf}};
use tauri::{AppHandle, Manager};

fn secret_path(app: &AppHandle, key: &str) -> Result<PathBuf> {
    if key.is_empty() || key.len() > 128 || !key.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c)) || key.starts_with('.') {
        return Err("凭证名称无效".into());
    }
    let base = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(base.join("credentials").join(format!("{key}.bin")))
}

#[cfg(windows)]
fn transform(input: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN},
    };
    let data = CRYPT_INTEGER_BLOB {
        cbData: input.len().try_into().map_err(|_| "凭证过长")?,
        pbData: input.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    // DPAPI does not modify its input. Its output is owned by LocalAlloc.
    let ok = unsafe {
        if encrypt {
            CryptProtectData(&data, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptUnprotectData(&data, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        }
    };
    if ok == 0 {
        return Err(format!("Windows 无法{}凭证（{}）", if encrypt { "保护" } else { "读取" }, std::io::Error::last_os_error()));
    }
    if output.pbData.is_null() { return Err("Windows 未返回凭证数据".into()); }
    let bytes = unsafe {
        let copy = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        copy
    };
    Ok(bytes)
}

#[cfg(not(windows))]
fn transform(_: &[u8], _: bool) -> Result<Vec<u8>> {
    Err("持久化登录与密钥需要 Windows 用户凭证保护".into())
}

fn read_at(path: &Path) -> Result<Option<String>> {
    let stored = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    String::from_utf8(transform(&stored, false)?)
        .map(Some).map_err(|_| "凭证数据无效".into())
}

fn write_at(path: &Path, value: &str) -> Result<()> {
    let encrypted = transform(value.as_bytes(), true)?;
    let dir = path.parent().ok_or("凭证目录无效")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    file.write_all(&encrypted).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    file.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn load_secret(app: &AppHandle, key: &str) -> Result<Option<String>> {
    read_at(&secret_path(app, key)?)
}

pub(crate) fn save_secret(app: &AppHandle, key: &str, value: &str) -> Result<()> {
    write_at(&secret_path(app, key)?, value)
}

pub(crate) fn remove_secret(app: &AppHandle, key: &str) -> Result<()> {
    match fs::remove_file(secret_path(app, key)?) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn windows_user_can_reopen_and_replace_an_encrypted_secret() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.bin");
        assert_eq!(read_at(&path).unwrap(), None);
        let sample = "fishshow-synthetic-token";
        write_at(&path, sample).unwrap();
        assert!(!fs::read(&path).unwrap().windows(sample.len()).any(|w| w == sample.as_bytes()));
        assert_eq!(read_at(&path).unwrap().as_deref(), Some(sample));
        write_at(&path, "替换凭证").unwrap();
        assert_eq!(read_at(&path).unwrap().as_deref(), Some("替换凭证"));
        fs::write(&path, b"broken").unwrap();
        assert!(read_at(&path).is_err());
    }
}
