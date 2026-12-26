use std::ffi::c_void;

use jni::{
    Env, JavaVM, jni_sig, jni_str,
    objects::{JObject, JValue},
    sys::{jint, jsize},
};
use serde_json::json;

const SDK_SENSITIVE_CLIPBOARD: jint = 33;

type GetCreatedVms = unsafe extern "C" fn(*mut *mut jni::sys::JavaVM, jsize, *mut jsize) -> jint;

struct JniErr(String);
impl From<jni::errors::Error> for JniErr {
    fn from(e: jni::errors::Error) -> Self {
        JniErr(format!("JNI error: {e}"))
    }
}

fn find_vm() -> Result<*mut jni::sys::JavaVM, String> {
    // SAFETY: valid C strings and JNI specification signature.
    unsafe {
        let lib = libc::dlopen(c"libnativehelper.so".as_ptr(), libc::RTLD_NOW);
        if lib.is_null() {
            return Err("libnativehelper.so unavailable".to_owned());
        }
        let sym = libc::dlsym(lib, c"JNI_GetCreatedJavaVMs".as_ptr());
        if sym.is_null() {
            return Err("JNI_GetCreatedJavaVMs missing".to_owned());
        }
        let get: GetCreatedVms = std::mem::transmute::<*mut c_void, GetCreatedVms>(sym);
        let mut vm = std::ptr::null_mut();
        let mut count: jsize = 0;
        if get(&mut vm, 1, &mut count) != 0 || count < 1 || vm.is_null() {
            return Err("no active JavaVM".to_owned());
        }
        Ok(vm)
    }
}

fn with_env<R: Send + 'static>(
    work: impl FnOnce(&mut Env<'_>) -> Result<R, String> + Send + 'static,
) -> Result<R, String> {
    std::thread::spawn(move || {
        let vm = find_vm()?;
        // SAFETY: pointer returned by runtime JNI_GetCreatedJavaVMs on an ephemeral thread.
        unsafe { JavaVM::from_raw(vm) }
            .attach_current_thread(|env| work(env).map_err(JniErr))
            .map_err(|e| e.0)
    })
    .join()
    .map_err(|_| "privacy shield JNI thread panicked".to_owned())?
}

fn current_application<'local>(env: &mut Env<'local>) -> Result<JObject<'local>, String> {
    let app = env
        .call_static_method(
            jni_str!("android/app/ActivityThread"),
            jni_str!("currentApplication"),
            jni_sig!("()Landroid/app/Application;"),
            &[],
        )
        .map_err(|e| { let _ = env.exception_clear(); format!("currentApplication error: {e}") })?
        .l()
        .map_err(|e| format!("currentApplication cast: {e}"))?;
    if app.is_null() {
        return Err("no Android Application".to_owned());
    }
    Ok(app)
}

fn current_activity<'local>(env: &mut Env<'local>) -> Result<JObject<'local>, String> {
    let thread = env
        .call_static_method(
            jni_str!("android/app/ActivityThread"),
            jni_str!("currentActivityThread"),
            jni_sig!("()Landroid/app/ActivityThread;"),
            &[],
        )
        .map_err(|e| { let _ = env.exception_clear(); format!("currentActivityThread error: {e}") })?
        .l()
        .map_err(|e| format!("currentActivityThread cast: {e}"))?;
    if thread.is_null() {
        return Err("no ActivityThread".to_owned());
    }
    let activities = env
        .get_field(
            &thread,
            jni_str!("mActivities"),
            jni_sig!("Landroid/util/ArrayMap;"),
        )
        .map_err(|e| { let _ = env.exception_clear(); format!("mActivities error: {e}") })?
        .l()
        .map_err(|e| format!("mActivities cast: {e}"))?;
    if activities.is_null() {
        return Err("no mActivities map".to_owned());
    }
    let values = env
        .call_method(
            &activities,
            jni_str!("values"),
            jni_sig!("()Ljava/util/Collection;"),
            &[],
        )
        .map_err(|e| { let _ = env.exception_clear(); format!("values error: {e}") })?
        .l()
        .map_err(|e| format!("values cast: {e}"))?;
    let iter = env
        .call_method(
            &values,
            jni_str!("iterator"),
            jni_sig!("()Ljava/util/Iterator;"),
            &[],
        )
        .map_err(|e| { let _ = env.exception_clear(); format!("iterator error: {e}") })?
        .l()
        .map_err(|e| format!("iterator cast: {e}"))?;

    let mut fallback: Option<JObject<'local>> = None;
    loop {
        let has_next = env
            .call_method(&iter, jni_str!("hasNext"), jni_sig!("()Z"), &[])
            .map_err(|e| { let _ = env.exception_clear(); format!("hasNext error: {e}") })?
            .z()
            .map_err(|e| format!("hasNext cast: {e}"))?;
        if !has_next {
            break;
        }
        let rec = env
            .call_method(&iter, jni_str!("next"), jni_sig!("()Ljava/lang/Object;"), &[])
            .map_err(|e| { let _ = env.exception_clear(); format!("next error: {e}") })?
            .l()
            .map_err(|e| format!("next cast: {e}"))?;
        if rec.is_null() {
            continue;
        }
        let paused = env
            .get_field(&rec, jni_str!("paused"), jni_sig!("Z"))
            .map(|v| v.z().unwrap_or(true))
            .unwrap_or(true);
        let activity = env
            .get_field(&rec, jni_str!("activity"), jni_sig!("Landroid/app/Activity;"))
            .map_err(|e| { let _ = env.exception_clear(); format!("activity field error: {e}") })?
            .l()
            .map_err(|e| format!("activity field cast: {e}"))?;
        if activity.is_null() {
            continue;
        }
        if !paused {
            return Ok(activity);
        }
        if fallback.is_none() {
            fallback = Some(activity);
        }
    }
    fallback.ok_or_else(|| "no active Android Activity".to_owned())
}

fn load_helper_class<'local>(
    env: &mut Env<'local>,
    context: &JObject<'_>,
) -> Result<jni::objects::JClass<'local>, String> {
    let loader = env
        .call_method(
            context,
            jni_str!("getClassLoader"),
            jni_sig!("()Ljava/lang/ClassLoader;"),
            &[],
        )
        .map_err(|e| { let _ = env.exception_clear(); format!("getClassLoader error: {e}") })?
        .l()
        .map_err(|e| format!("getClassLoader cast: {e}"))?;
    let name: JObject<'_> = env
        .new_string("nsh.privacy.PrivacyShieldHelper")
        .map_err(|e| format!("helper class name error: {e}"))?
        .into();
    let cls_obj = env
        .call_method(
            &loader,
            jni_str!("loadClass"),
            jni_sig!("(Ljava/lang/String;)Ljava/lang/Class;"),
            &[JValue::Object(&name)],
        )
        .map_err(|e| { let _ = env.exception_clear(); format!("loadClass error: {e}") })?
        .l()
        .map_err(|e| format!("loadClass cast: {e}"))?;
    env.cast_local::<jni::objects::JClass>(cls_obj).map_err(|e| format!("cast JClass error: {e}"))
}

fn sdk_int(env: &mut Env<'_>) -> jint {
    env.get_static_field(
        jni_str!("android/os/Build"),
        jni_str!("SDK_INT"),
        jni_sig!("I"),
    )
    .ok()
    .and_then(|v| v.i().ok())
    .unwrap_or(0)
}

pub fn capabilities_json() -> String {
    let sensitive = with_env(|env| Ok(sdk_int(env) >= SDK_SENSITIVE_CLIPBOARD)).unwrap_or(false);
    json!({
        "platform": "android",
        "screenCaptureSupported": true,
        "sensitiveClipboardSupported": sensitive,
    })
    .to_string()
}

pub fn set_screen_capture_protected(enabled: bool) -> Result<bool, String> {
    with_env(move |env| {
        let activity = current_activity(env)?;
        let cls = load_helper_class(env, &activity)?;
        let confirmed = env
            .call_static_method(
                &cls,
                jni_str!("setScreenCaptureProtected"),
                jni_sig!("(Landroid/app/Activity;Z)Z"),
                &[JValue::Object(&activity), JValue::Bool(enabled)],
            )
            .map_err(|e| {
                let _ = env.exception_clear();
                format!("helper setScreenCaptureProtected error: {e}")
            })?
            .z()
            .map_err(|e| format!("setScreenCaptureProtected cast: {e}"))?;
        if !confirmed {
            return Err("screen-capture-protection-unconfirmed".to_owned());
        }
        Ok(true)
    })
}

pub fn copy_sensitive_text(text: &str) -> Result<bool, String> {
    let text = text.to_owned();
    with_env(move |env| {
        let app = current_application(env)?;
        let cls = load_helper_class(env, &app)?;
        let payload: JObject<'_> = env
            .new_string(&text)
            .map_err(|e| format!("payload string error: {e}"))?
            .into();
        let ok = env
            .call_static_method(
                &cls,
                jni_str!("copySensitiveText"),
                jni_sig!("(Landroid/content/Context;Ljava/lang/String;)Z"),
                &[JValue::Object(&app), JValue::Object(&payload)],
            )
            .map_err(|e| {
                let _ = env.exception_clear();
                format!("helper copySensitiveText error: {e}")
            })?
            .z()
            .map_err(|e| format!("copySensitiveText cast: {e}"))?;
        Ok(ok)
    })
}

pub fn clear_sensitive_clipboard() -> Result<bool, String> {
    with_env(move |env| {
        let app = current_application(env)?;
        let cls = load_helper_class(env, &app)?;
        let ok = env
            .call_static_method(
                &cls,
                jni_str!("clearSensitiveClipboard"),
                jni_sig!("(Landroid/content/Context;)Z"),
                &[JValue::Object(&app)],
            )
            .map_err(|e| {
                let _ = env.exception_clear();
                format!("helper clearSensitiveClipboard error: {e}")
            })?
            .z()
            .map_err(|e| format!("clearSensitiveClipboard cast: {e}"))?;
        Ok(ok)
    })
}

// This API runs on NSH's UI thread after mount. Use its surface-scoped anchor rather
// than assuming the topmost application window belongs to this particular sheet.
pub fn protect_dialog_of(node: nsh_core::NodeId) -> bool {
    use nsh::jni::objects::{JClass, JValue};
    nsh::with_env(|env| {
        let Some(anchor) = nsh::native_view(env, node)? else {
            return Ok(false);
        };
        let Some(activity) = nsh::presenting_activity(env)? else {
            return Ok(false);
        };
        let loader = env
            .call_method(activity.as_obj(), "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
            .l()?;
        let name = env.new_string("nsh.privacy.DialogGuard")?;
        let class = env
            .call_method(loader, "loadClass", "(Ljava/lang/String;)Ljava/lang/Class;", &[JValue::Object(&name)])?
            .l()?;
        env.call_static_method(
            JClass::from(class),
            "install",
            "(Landroid/app/Activity;Landroid/view/View;)Z",
            &[JValue::Object(activity.as_obj()), JValue::Object(anchor.as_obj())],
        )?
        .z()
    })
    .unwrap_or(false)
}
