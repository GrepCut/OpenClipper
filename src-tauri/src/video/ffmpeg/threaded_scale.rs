use std::ptr;

use ffmpeg_next::software::scaling::{context::Definition, flag::Flags};
use ffmpeg_next::{self as ffmpeg, ffi, format::Pixel, frame::Video};

/// `sws_getContext` equivalent with slice threading. The legacy `sws_scale`
/// ignores threads, so frames go through `sws_scale_frame`.
pub(crate) struct ThreadedScaler {
    context: *mut ffi::SwsContext,
    input: Definition,
}

// The context is owned and only used by one thread at a time.
unsafe impl Send for ThreadedScaler {}

impl ThreadedScaler {
    pub(crate) fn get(
        src_format: Pixel,
        src_width: u32,
        src_height: u32,
        dst_format: Pixel,
        dst_width: u32,
        dst_height: u32,
        flags: Flags,
    ) -> Result<Self, ffmpeg::Error> {
        unsafe {
            let context = ffi::sws_alloc_context();
            if context.is_null() {
                return Err(ffmpeg::Error::from(ffi::AVERROR(ffi::ENOMEM)));
            }
            let mut scaler = Self {
                context,
                input: Definition { format: src_format, width: src_width, height: src_height },
            };
            (*context).src_w = src_width as i32;
            (*context).src_h = src_height as i32;
            (*context).src_format = ffi::AVPixelFormat::from(src_format) as i32;
            (*context).dst_w = dst_width as i32;
            (*context).dst_h = dst_height as i32;
            (*context).dst_format = ffi::AVPixelFormat::from(dst_format) as i32;
            (*context).flags = flags.bits() as u32;
            (*context).threads = 0;
            let status = ffi::sws_init_context(scaler.context, ptr::null_mut(), ptr::null_mut());
            if status < 0 {
                ffi::sws_free_context(&mut scaler.context);
                return Err(status.into());
            }
            Ok(scaler)
        }
    }

    pub(crate) fn input(&self) -> &Definition {
        &self.input
    }

    pub(crate) fn run(&mut self, input: &Video, output: &mut Video) -> Result<(), ffmpeg::Error> {
        let status = unsafe { ffi::sws_scale_frame(self.context, output.as_mut_ptr(), input.as_ptr()) };
        if status < 0 {
            return Err(status.into());
        }
        Ok(())
    }
}

impl Drop for ThreadedScaler {
    fn drop(&mut self) {
        unsafe { ffi::sws_free_context(&mut self.context) };
    }
}
