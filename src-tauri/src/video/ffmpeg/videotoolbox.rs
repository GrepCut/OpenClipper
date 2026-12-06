use std::ptr;

use ffmpeg_next::{self as ffmpeg, ffi, format::Pixel, frame::Video};

pub(crate) fn configure(decoder: &mut ffmpeg::decoder::Decoder) {
    if std::env::var("OPEN_CLIPPER_VIDEOTOOLBOX").as_deref() == Ok("0") {
        return;
    }
    if !matches!(
        decoder.id(),
        ffmpeg::codec::Id::H264 | ffmpeg::codec::Id::HEVC
    ) {
        return;
    }
    // FFmpeg takes ownership of the freshly created AVBufferRef with the context.
    unsafe {
        let mut device = ptr::null_mut();
        let result = ffi::av_hwdevice_ctx_create(
            &mut device,
            ffi::AVHWDeviceType::AV_HWDEVICE_TYPE_VIDEOTOOLBOX,
            ptr::null(),
            ptr::null_mut(),
            0,
        );
        if result >= 0 {
            let context = decoder.as_mut_ptr();
            (*context).hw_device_ctx = device;
            (*context).get_format = Some(prefer_videotoolbox);
        } else {
            log::warn!("VideoToolbox unavailable: {}", ffmpeg::Error::from(result));
        }
    }
}

unsafe extern "C" fn prefer_videotoolbox(
    context: *mut ffi::AVCodecContext,
    formats: *const ffi::AVPixelFormat,
) -> ffi::AVPixelFormat {
    // FFmpeg supplies a contiguous list terminated by AV_PIX_FMT_NONE.
    let mut format = formats;
    while *format != ffi::AVPixelFormat::AV_PIX_FMT_NONE {
        if *format == ffi::AVPixelFormat::AV_PIX_FMT_VIDEOTOOLBOX {
            return *format;
        }
        format = format.add(1);
    }
    ffi::avcodec_default_get_format(context, formats)
}

/// Exposes a VideoToolbox frame's pixel buffer in place. Unified memory makes
/// this a lock instead of a full-frame copy; falls back to `transfer`.
pub(crate) fn map(frame: &Video) -> Result<Option<Video>, ffmpeg::Error> {
    if frame.format() != Pixel::VIDEOTOOLBOX {
        return Ok(None);
    }
    let mut mapped = Video::empty();
    // The mapping holds a reference to the hardware frame until it is dropped.
    let status = unsafe {
        ffi::av_hwframe_map(mapped.as_mut_ptr(), frame.as_ptr(), ffi::AV_HWFRAME_MAP_READ as i32)
    };
    if status < 0 {
        return transfer(frame);
    }
    let status = unsafe { ffi::av_frame_copy_props(mapped.as_mut_ptr(), frame.as_ptr()) };
    if status < 0 {
        return Err(status.into());
    }
    Ok(Some(mapped))
}

pub(crate) fn transfer(frame: &Video) -> Result<Option<Video>, ffmpeg::Error> {
    if frame.format() != Pixel::VIDEOTOOLBOX {
        return Ok(None);
    }
    let mut software = Video::empty();
    // Unlike the pixel transfer, copying properties preserves decoded timestamps.
    unsafe {
        let status = ffi::av_hwframe_transfer_data(software.as_mut_ptr(), frame.as_ptr(), 0);
        if status < 0 {
            return Err(status.into());
        }
        let status = ffi::av_frame_copy_props(software.as_mut_ptr(), frame.as_ptr());
        if status < 0 {
            return Err(status.into());
        }
    }
    Ok(Some(software))
}
