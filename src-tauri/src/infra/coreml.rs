//! Native Core ML sessions (fp16 ML Programs) for models that ONNX Runtime's
//! Core ML provider runs slowly: it keeps them fp32 and splits them around
//! unsupported nodes. scripts/models/make-coreml-native-models.py converts them.

use std::path::{Path, PathBuf};

use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::AnyThread;
use objc2_core_ml::{
    MLComputeUnits, MLDictionaryFeatureProvider, MLFeatureProvider, MLFeatureValue, MLModel,
    MLModelConfiguration, MLMultiArray, MLMultiArrayDataType,
};
use objc2_foundation::{NSArray, NSDictionary, NSError, NSNumber, NSString, NSURL};

pub struct CoreMlModel {
    model: Retained<MLModel>,
    input_name: Retained<NSString>,
    output_names: Vec<Retained<NSString>>,
}

// SAFETY: MLModel and the immutable NSStrings may move between threads; Apple
// documents MLModel predictions as callable from any thread. Every owner uses
// the model from one thread at a time (a worker, or behind a Mutex).
unsafe impl Send for CoreMlModel {}

/// Core ML output names must be identifiers; the converter prefixes the rest with `var_`.
/// Keep in sync with `coreml_output_name` in make-coreml-native-models.py.
fn coreml_output_name(name: &str) -> String {
    let name = name.replace(['-', '.'], "_");
    if name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') {
        name
    } else {
        format!("var_{name}")
    }
}

/// `OPEN_CLIPPER_COREML=cpu` or `OPEN_CLIPPER_COREML_NATIVE=0` keeps every model on ONNX Runtime.
pub fn enabled() -> bool {
    std::env::var("OPEN_CLIPPER_COREML").as_deref() != Ok("cpu")
        && std::env::var("OPEN_CLIPPER_COREML_NATIVE").as_deref() != Ok("0")
}

fn ns_error(context: &str, error: &NSError) -> String {
    format!("{context}: {}", error.localizedDescription())
}

/// Compiled models are cached per app version and package timestamp; Core ML
/// compiles into a temporary directory that does not outlive the process.
fn compiled_model(package: &Path) -> Result<PathBuf, String> {
    let manifest = package.join("Manifest.json");
    let modified = manifest
        .metadata()
        .and_then(|metadata| metadata.modified())
        .map_err(|error| format!("{}: {error}", manifest.display()))?
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |age| age.as_nanos());
    let name = package
        .file_stem()
        .and_then(|stem| stem.to_str())
        .ok_or("Invalid Core ML package name")?;
    let cache = dirs::cache_dir()
        .ok_or("No cache directory")?
        .join(crate::infra::APP_IDENTIFIER)
        .join("coreml-native")
        .join(env!("CARGO_PKG_VERSION"))
        .join(format!("{name}-{modified}"));
    let compiled = cache.join(format!("{name}.mlmodelc"));
    if compiled.is_dir() {
        return Ok(compiled);
    }

    let source = NSURL::fileURLWithPath(&NSString::from_str(&package.to_string_lossy()));
    #[allow(deprecated)] // The async variant needs a run loop; workers are plain threads.
    let temporary = unsafe { MLModel::compileModelAtURL_error(&source) }
        .map_err(|error| ns_error("Core ML compile", &error))?;
    let temporary = PathBuf::from(
        temporary
            .path()
            .ok_or("Core ML compile returned no path")?
            .to_string(),
    );
    std::fs::create_dir_all(&cache).map_err(|error| error.to_string())?;
    // Another worker may have finished the same compilation first.
    if std::fs::rename(&temporary, &compiled).is_err() && !compiled.is_dir() {
        copy_dir(&temporary, &compiled).map_err(|error| error.to_string())?;
        let _ = std::fs::remove_dir_all(&temporary);
    }
    Ok(compiled)
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

impl CoreMlModel {
    pub fn open(
        package: &Path,
        input_name: &str,
        output_names: &[&str],
        compute_units: MLComputeUnits,
    ) -> Result<Self, String> {
        let model = load_compiled(&compiled_model(package)?, compute_units)?;
        Ok(Self {
            model,
            input_name: NSString::from_str(input_name),
            output_names: output_names
                .iter()
                .map(|name| NSString::from_str(&coreml_output_name(name)))
                .collect(),
        })
    }

    /// Loads a model published already compiled (`.mlmodelc`) for `predict`.
    pub fn open_compiled(model: &Path, compute_units: MLComputeUnits) -> Result<Self, String> {
        Ok(Self {
            model: load_compiled(model, compute_units)?,
            input_name: NSString::new(),
            output_names: Vec::new(),
        })
    }

    /// Runs a model with several named inputs; `output` receives `outputs` in
    /// order, Int32 values converted to f32 (exact below 2^24).
    pub fn predict(
        &mut self,
        inputs: &[(&str, &[i64], Tensor<'_>)],
        outputs: &[&str],
        output: &mut Vec<Vec<f32>>,
    ) -> Result<(), String> {
        let mut arrays = Vec::with_capacity(inputs.len());
        for (name, shape, tensor) in inputs {
            let mut array = CoreMlArray::zeros(shape, tensor.data_type())?;
            if array.len != tensor.len() {
                return Err(format!("Input {name} has {} values for shape {shape:?}", tensor.len()));
            }
            match tensor {
                Tensor::F32(values) => array.f32_mut().copy_from_slice(values),
                Tensor::I32(values) => array.i32_mut().copy_from_slice(values),
            }
            arrays.push((*name, array));
        }
        let named: Vec<(&str, &CoreMlArray)> = arrays.iter().map(|(name, array)| (*name, array)).collect();
        let results = self.predict_arrays(&named, outputs)?;
        output.resize_with(outputs.len(), Vec::new);
        output.truncate(outputs.len());
        for (array, destination) in results.iter().zip(output.iter_mut()) {
            array.read_f32(destination)?;
        }
        Ok(())
    }

    /// Like `predict`, over arrays the caller keeps: inputs updated in place between
    /// calls (a KV cache) or one model's output fed into the next, without copies.
    pub fn predict_arrays(
        &mut self,
        inputs: &[(&str, &CoreMlArray)],
        outputs: &[&str],
    ) -> Result<Vec<CoreMlArray>, String> {
        autoreleasepool(|_| {
            let names: Vec<Retained<NSString>> = inputs.iter().map(|(name, _)| NSString::from_str(name)).collect();
            let values: Vec<Retained<MLFeatureValue>> = inputs
                .iter()
                .map(|(_, array)| unsafe { MLFeatureValue::featureValueWithMultiArray(&array.array) })
                .collect();
            let names: Vec<&NSString> = names.iter().map(|name| &**name).collect();
            let values: Vec<&AnyObject> = values.iter().map(|value| -> &AnyObject { value }).collect();
            let features = NSDictionary::from_slices(&names, &values);
            let result = self.run(&features)?;
            outputs
                .iter()
                .map(|name| {
                    unsafe { result.featureValueForName(&NSString::from_str(name)) }
                        .and_then(|value| unsafe { value.multiArrayValue() })
                        .map(CoreMlArray::output)
                        .ok_or_else(|| format!("Missing Core ML output {name}"))
                })
                .collect()
        })
    }

    fn run(
        &self,
        features: &NSDictionary<NSString, AnyObject>,
    ) -> Result<Retained<ProtocolObject<dyn MLFeatureProvider>>, String> {
        let provider = unsafe {
            MLDictionaryFeatureProvider::initWithDictionary_error(
                MLDictionaryFeatureProvider::alloc(),
                features,
            )
        }
        .map_err(|error| ns_error("Core ML features", &error))?;
        unsafe {
            self.model
                .predictionFromFeatures_error(ProtocolObject::from_ref(&*provider))
        }
        .map_err(|error| ns_error("Core ML prediction", &error))
    }

    pub fn evaluate_into(
        &mut self,
        shape: &[i64],
        input: &[f32],
        output: &mut Vec<Vec<f32>>,
    ) -> Result<(), String> {
        self.evaluate(shape, input.len(), |data| data.copy_from_slice(input), output)
    }

    /// uint8 pixels go in as float: Core ML has no uint8 tensors, and 0..255 is exact.
    pub fn evaluate_u8_into(
        &mut self,
        shape: &[i64],
        input: &[u8],
        output: &mut Vec<Vec<f32>>,
    ) -> Result<(), String> {
        self.evaluate(
            shape,
            input.len(),
            |data| {
                for (value, &pixel) in data.iter_mut().zip(input) {
                    *value = f32::from(pixel);
                }
            },
            output,
        )
    }

    fn evaluate(
        &mut self,
        shape: &[i64],
        len: usize,
        fill: impl FnOnce(&mut [f32]),
        output: &mut Vec<Vec<f32>>,
    ) -> Result<(), String> {
        let expected: i64 = shape.iter().product();
        if expected != len as i64 {
            return Err(format!("Input has {len} values for shape {shape:?}"));
        }
        autoreleasepool(|_| {
            let array = new_array(shape, MLMultiArrayDataType::Float32)?;
            // SAFETY: a freshly created array is contiguous first-major Float32 storage
            // of `len` scalars, owned by `array` for the rest of this scope.
            #[allow(deprecated)]
            let data = unsafe {
                std::slice::from_raw_parts_mut(array.dataPointer().as_ptr().cast::<f32>(), len)
            };
            fill(data);

            let value = unsafe { MLFeatureValue::featureValueWithMultiArray(&array) };
            let value: &AnyObject = &value;
            let features = NSDictionary::from_slices(&[&*self.input_name], &[value]);
            let result = self.run(&features)?;

            output.resize_with(self.output_names.len(), Vec::new);
            output.truncate(self.output_names.len());
            for (name, destination) in self.output_names.iter().zip(output.iter_mut()) {
                let array = unsafe { result.featureValueForName(name) }
                    .and_then(|value| unsafe { value.multiArrayValue() })
                    .ok_or_else(|| format!("Missing Core ML output {name}"))?;
                copy_output(&array, destination)?;
            }
            Ok(())
        })
    }
}

/// An input of `CoreMlModel::predict`.
pub enum Tensor<'a> {
    F32(&'a [f32]),
    I32(&'a [i32]),
}

impl Tensor<'_> {
    fn len(&self) -> usize {
        match self {
            Self::F32(values) => values.len(),
            Self::I32(values) => values.len(),
        }
    }

    fn data_type(&self) -> MLMultiArrayDataType {
        match self {
            Self::F32(_) => MLMultiArrayDataType::Float32,
            Self::I32(_) => MLMultiArrayDataType::Int32,
        }
    }
}

/// A Core ML multi-array that outlives one prediction.
pub struct CoreMlArray {
    array: Retained<MLMultiArray>,
    len: usize,
    /// Created here: contiguous first-major storage, safe to write through slices.
    owned_layout: bool,
}

// SAFETY: as for `CoreMlModel`; each array is used by one thread at a time.
unsafe impl Send for CoreMlArray {}

impl CoreMlArray {
    pub fn zeros(shape: &[i64], data_type: MLMultiArrayDataType) -> Result<Self, String> {
        let array = new_array(shape, data_type)?;
        let len = shape.iter().product::<i64>().max(0) as usize;
        let mut created = Self { array, len, owned_layout: true };
        // Core ML does not clear new arrays.
        match data_type {
            MLMultiArrayDataType::Float16 => created.f16_mut().fill(0),
            MLMultiArrayDataType::Float32 => created.f32_mut().fill(0.0),
            MLMultiArrayDataType::Int32 => created.i32_mut().fill(0),
            other => return Err(format!("Core ML array type {other:?} is not supported")),
        }
        Ok(created)
    }

    fn output(array: Retained<MLMultiArray>) -> Self {
        let len = unsafe { array.count() }.max(0) as usize;
        Self { array, len, owned_layout: false }
    }

    fn slice_mut<T>(&mut self, data_type: MLMultiArrayDataType) -> &mut [T] {
        assert!(self.owned_layout, "only arrays created by CoreMlArray::zeros are writable");
        assert_eq!(unsafe { self.array.dataType() }, data_type);
        // SAFETY: `zeros` made contiguous storage of `len` scalars of `data_type`,
        // owned by `array`, and `&mut self` makes this the only view of it.
        #[allow(deprecated)]
        unsafe {
            std::slice::from_raw_parts_mut(self.array.dataPointer().as_ptr().cast::<T>(), self.len)
        }
    }

    /// IEEE half floats as raw bits (see `f32_to_f16`).
    pub fn f16_mut(&mut self) -> &mut [u16] {
        self.slice_mut(MLMultiArrayDataType::Float16)
    }

    pub fn f32_mut(&mut self) -> &mut [f32] {
        self.slice_mut(MLMultiArrayDataType::Float32)
    }

    pub fn i32_mut(&mut self) -> &mut [i32] {
        self.slice_mut(MLMultiArrayDataType::Int32)
    }

    pub fn read_f32(&self, destination: &mut Vec<f32>) -> Result<(), String> {
        copy_output(&self.array, destination)
    }
}

/// Round-to-nearest-even f32 -> IEEE half bits.
pub fn f32_to_f16(value: f32) -> u16 {
    let bits = value.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exponent = ((bits >> 23) & 0xff) as i32;
    let mantissa = bits & 0x7f_ffff;
    if exponent == 0xff {
        return sign | 0x7c00 | if mantissa != 0 { 0x200 } else { 0 };
    }
    let half_exponent = exponent - 127 + 15;
    if half_exponent >= 0x1f {
        return sign | 0x7c00;
    }
    if half_exponent <= 0 {
        if half_exponent < -10 {
            return sign;
        }
        // Subnormal: shift the implicit-one mantissa into place, rounding to even.
        let full = mantissa | 0x80_0000;
        let shift = (14 - half_exponent) as u32;
        let half = full >> shift;
        let rest = full & ((1 << shift) - 1);
        let midpoint = 1 << (shift - 1);
        let round = (rest > midpoint || (rest == midpoint && half & 1 == 1)) as u32;
        return sign | (half + round) as u16;
    }
    let half = ((half_exponent as u32) << 10) | (mantissa >> 13);
    let rest = mantissa & 0x1fff;
    let round = (rest > 0x1000 || (rest == 0x1000 && half & 1 == 1)) as u32;
    // A carry out of the mantissa correctly bumps the exponent (up to infinity).
    sign | (half + round) as u16
}

fn load_compiled(compiled: &Path, compute_units: MLComputeUnits) -> Result<Retained<MLModel>, String> {
    let url = NSURL::fileURLWithPath(&NSString::from_str(&compiled.to_string_lossy()));
    unsafe {
        let configuration = MLModelConfiguration::new();
        configuration.setComputeUnits(compute_units);
        MLModel::modelWithContentsOfURL_configuration_error(&url, &configuration)
    }
    .map_err(|error| ns_error("Core ML load", &error))
}

fn new_array(shape: &[i64], data_type: MLMultiArrayDataType) -> Result<Retained<MLMultiArray>, String> {
    let dims: Vec<Retained<NSNumber>> = shape.iter().map(|&dim| NSNumber::new_i64(dim)).collect();
    unsafe {
        MLMultiArray::initWithShape_dataType_error(
            MLMultiArray::alloc(),
            &NSArray::from_retained_slice(&dims),
            data_type,
        )
    }
    .map_err(|error| ns_error("Core ML input", &error))
}

/// Copies a Float32, Float16 (what fp16 ML Programs return) or Int32 multi-array
/// into `destination`.
fn copy_output(array: &MLMultiArray, destination: &mut Vec<f32>) -> Result<(), String> {
    match unsafe { array.dataType() } {
        MLMultiArrayDataType::Float32 => copy_strided::<f32>(array, destination, |value| value),
        MLMultiArrayDataType::Float16 => copy_strided::<u16>(array, destination, f16_to_f32),
        MLMultiArrayDataType::Int32 => copy_strided::<i32>(array, destination, |value| value as f32),
        other => Err(format!("Core ML output type {other:?} is not Float32/Float16/Int32")),
    }
}

fn f16_to_f32(bits: u16) -> f32 {
    let sign = u32::from(bits >> 15) << 31;
    let exponent = u32::from((bits >> 10) & 0x1f);
    let mantissa = u32::from(bits & 0x3ff);
    let magnitude = match exponent {
        // Zero and subnormals: mantissa * 2^-24, exact in f32.
        0 => {
            let value = mantissa as f32 * 2f32.powi(-24);
            return if sign == 0 { value } else { -value };
        }
        0x1f => 0xff << 23 | mantissa << 13,
        _ => (exponent + 127 - 15) << 23 | mantissa << 13,
    };
    f32::from_bits(sign | magnitude)
}

/// Copies in first-major order. GPU outputs may carry padded strides, so
/// non-contiguous layouts are walked element by element.
fn copy_strided<T: Copy>(
    array: &MLMultiArray,
    destination: &mut Vec<f32>,
    convert: impl Fn(T) -> f32,
) -> Result<(), String> {
    let (shape, strides) = unsafe { (array.shape(), array.strides()) };
    let shape: Vec<usize> = shape.iter().map(|dim| dim.as_usize()).collect();
    let strides: Vec<usize> = strides.iter().map(|stride| stride.as_usize()).collect();
    let count: usize = shape.iter().product();
    let extent = shape
        .iter()
        .zip(&strides)
        .map(|(dim, stride)| dim.saturating_sub(1) * stride)
        .sum::<usize>()
        + 1;
    // SAFETY: Core ML backs the array with storage covering every strided element.
    #[allow(deprecated)]
    let source = unsafe {
        std::slice::from_raw_parts(array.dataPointer().as_ptr().cast::<T>(), extent)
    };

    destination.clear();
    destination.reserve(count);
    let mut contiguous = 1;
    let packed = shape.iter().zip(&strides).rev().all(|(dim, stride)| {
        let ok = *dim == 1 || *stride == contiguous;
        contiguous *= dim;
        ok
    });
    if packed {
        destination.extend(source[..count].iter().map(|&value| convert(value)));
        return Ok(());
    }
    let mut index = vec![0usize; shape.len()];
    for _ in 0..count {
        let offset: usize = index.iter().zip(&strides).map(|(i, stride)| i * stride).sum();
        destination.push(convert(source[offset]));
        for axis in (0..shape.len()).rev() {
            index[axis] += 1;
            if index[axis] < shape[axis] {
                break;
            }
            index[axis] = 0;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{coreml_output_name, f16_to_f32, f32_to_f16};

    #[test]
    fn converts_half_floats() {
        for (bits, value) in [
            (0x0000, 0.0),
            (0x3c00, 1.0),
            (0xc000, -2.0),
            (0x3555, 0.333_251_95),
            (0x7bff, 65504.0),
            (0x0001, 2f32.powi(-24)),
            (0x8200, -(2f32.powi(-15))),
        ] {
            assert_eq!(f16_to_f32(bits), value, "{bits:#06x}");
        }
        assert!(f16_to_f32(0x7c00).is_infinite());
        assert!(f16_to_f32(0x7e00).is_nan());
    }

    #[test]
    fn rounds_floats_to_half() {
        // Every half value survives a round trip.
        for bits in 0..=0xffffu16 {
            let value = f16_to_f32(bits);
            if !value.is_nan() {
                assert_eq!(f32_to_f16(value), bits, "{bits:#06x}");
            }
        }
        assert_eq!(f32_to_f16(1.0 + 2f32.powi(-11)), 0x3c00); // tie -> even
        assert_eq!(f32_to_f16(1.0 + 3.0 * 2f32.powi(-11)), 0x3c02); // tie -> even
        assert_eq!(f32_to_f16(1e6), 0x7c00);
        assert_eq!(f32_to_f16(-10000.0), 0xf0e2);
        assert!(f16_to_f32(f32_to_f16(f32::NAN)).is_nan());
    }

    #[test]
    fn output_names_match_the_converter() {
        assert_eq!(coreml_output_name("output"), "output");
        assert_eq!(coreml_output_name("384_cls_8"), "var_384_cls_8");
        assert_eq!(coreml_output_name("a-b.c"), "a_b_c");
    }
}
