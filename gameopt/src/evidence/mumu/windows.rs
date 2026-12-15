use super::FileVersion;
use std::{ffi::c_void, io, mem::size_of, os::windows::ffi::OsStrExt, path::Path};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, VS_FIXEDFILEINFO,
};

const MAX_RESOURCE: u32 = 1024 * 1024;
const SIGNATURE: u32 = 0xFEEF04BD;
const NOT_FOUND: [i32; 3] = [1812, 1813, 1814];

pub(super) fn file_version(path: &Path) -> io::Result<FileVersion> {
    let mut name: Vec<u16> = path.as_os_str().encode_wide().collect();
    if name.contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "path contains NUL",
        ));
    }
    name.push(0);
    let mut unused = 0;
    // SAFETY: name is NUL-terminated and unused is a writable DWORD.
    let length = unsafe { GetFileVersionInfoSizeW(name.as_ptr(), &mut unused) };
    if length == 0 {
        let error = io::Error::last_os_error();
        if error
            .raw_os_error()
            .is_some_and(|code| NOT_FOUND.contains(&code))
        {
            return Ok(FileVersion {
                status: "no_file_version_resource",
                file_version: None,
            });
        }
        return Err(error);
    }
    if length > MAX_RESOURCE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "file version resource exceeds 1 MiB",
        ));
    }
    let mut bytes = vec![0u32; (length as usize).div_ceil(size_of::<u32>())];
    // SAFETY: the initialized buffer is aligned and writable for at least length bytes.
    if unsafe { GetFileVersionInfoW(name.as_ptr(), 0, length, bytes.as_mut_ptr().cast()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut value: *mut c_void = std::ptr::null_mut();
    let mut size = 0;
    let root = [u16::from(b'\\'), 0];
    // SAFETY: query the root of the initialized version buffer, keeping it alive below.
    if unsafe { VerQueryValueW(bytes.as_ptr().cast(), root.as_ptr(), &mut value, &mut size) } == 0 {
        return Ok(FileVersion {
            status: "no_fixed_file_version",
            file_version: None,
        });
    }
    let value_offset = (value as usize).checked_sub(bytes.as_ptr() as usize);
    let record_size = size_of::<VS_FIXEDFILEINFO>();
    if (size as usize) < record_size
        || value_offset
            .and_then(|offset| offset.checked_add(record_size))
            .is_none_or(|end| end > length as usize)
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid fixed file-version resource",
        ));
    }
    // SAFETY: verified range lies within initialized data; all fields are DWORDs.
    let fixed = unsafe { value.cast::<VS_FIXEDFILEINFO>().read_unaligned() };
    if fixed.dwSignature != SIGNATURE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid file-version signature",
        ));
    }
    Ok(FileVersion {
        status: "file_version_resource",
        file_version: Some([
            (fixed.dwFileVersionMS >> 16) as u16,
            fixed.dwFileVersionMS as u16,
            (fixed.dwFileVersionLS >> 16) as u16,
            fixed.dwFileVersionLS as u16,
        ]),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_reader_loads_fixed_version_from_windows_inbox_file() {
        let root = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap());
        let path = root.join("System32").join("kernel32.dll");
        let version = file_version(&path).unwrap();
        assert_eq!(version.status, "file_version_resource");
        assert!(version.file_version.unwrap()[0] > 0);
    }
}
