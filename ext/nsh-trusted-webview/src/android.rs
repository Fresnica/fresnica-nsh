//! Android JNI bridge for `TrustedWebViewBox`.

use std::{
    collections::HashMap,
    rc::Rc,
    sync::{
        LazyLock, Mutex, MutexGuard,
        atomic::{AtomicI64, Ordering},
    },
};

use nsh::{
    ComponentContext, Components, NativeComponent,
    jni::{
        JNIEnv,
        objects::{GlobalRef, JClass, JObject, JString, JValue},
        sys::{jlong, jobject},
    },
    proxy::{self, Proxy},
};
use nsh_core::JsonValue;

use crate::view::VIEW_COMPONENT;

const CLASS: &str = "nsh.webview.TrustedWebViewBox";

static VIEWS: LazyLock<Mutex<HashMap<i64, GlobalRef>>> = LazyLock::new(Mutex::default);
static NEXT_VIEW_ID: AtomicI64 = AtomicI64::new(1);

fn views() -> MutexGuard<'static, HashMap<i64, GlobalRef>> {
    VIEWS.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn register(components: &Components) {
    components.register(
        VIEW_COMPONENT,
        Rc::new(|context: ComponentContext| -> Box<dyn NativeComponent> {
            match context.with_env(|env| AndroidTrustedWebView::new(env, &context)) {
                Ok(v) => Box::new(v),
                Err(error) => {
                    log::error!("nsh-trusted-webview: failed to construct TrustedWebViewBox: {error}");
                    context.emit(
                        "error",
                        serde_json::json!({
                            "viewId": 0,
                            "code": "ERR_INIT_FAILED",
                            "message": format!("TrustedWebViewBox init failed: {error}"),
                        }),
                    );
                    Box::new(Empty::new(&context))
                }
            }
        }),
    );
}

struct AndroidTrustedWebView {
    box_obj: GlobalRef,
    view: GlobalRef,
    _listener: Proxy,
    view_id: i64,
}

impl AndroidTrustedWebView {
    fn new(
        env: &mut JNIEnv<'_>,
        context: &ComponentContext,
    ) -> nsh::jni::errors::Result<Self> {
        let cls = load_class(env, context.android_context().as_obj())?;
        let told = context.clone();
        let listener = proxy::implement(
            env,
            &["java.util.function.BiConsumer"],
            move |env, method, args| {
                if method == "accept" {
                    let a0 = env.get_object_array_element(args, 0)?;
                    let name = jstring_to_rust(env, a0)?;
                    let a1 = env.get_object_array_element(args, 1)?;
                    let json = jstring_to_rust(env, a1)?;
                    told.emit(
                        &name,
                        serde_json::from_str(&json).unwrap_or(JsonValue::Null),
                    );
                }
                Ok(None)
            },
        )?;

        let view_id = NEXT_VIEW_ID.fetch_add(1, Ordering::Relaxed);
        let box_local = env.new_object(
            &cls,
            "(Landroid/content/Context;Ljava/util/function/BiConsumer;J)V",
            &[
                JValue::Object(context.android_context().as_obj()),
                JValue::Object(listener.as_obj()),
                JValue::Long(view_id as jlong),
            ],
        )?;
        let view_local = env
            .call_method(&box_local, "view", "()Landroid/view/View;", &[])?
            .l()?;
        let box_obj = env.new_global_ref(box_local)?;
        let view = env.new_global_ref(view_local)?;
        views().insert(view_id, box_obj.clone());

        Ok(Self {
            box_obj,
            view,
            _listener: listener,
            view_id,
        })
    }
}

impl NativeComponent for AndroidTrustedWebView {
    fn view(&self) -> &GlobalRef {
        &self.view
    }

    fn set_prop(&mut self, env: &mut JNIEnv<'_>, name: &str, value: Option<&JsonValue>) {
        match name {
            "allowedOrigin" => {
                let s = value.and_then(JsonValue::as_str).unwrap_or("");
                if let Ok(js) = env.new_string(s) {
                    let _ = env.call_method(
                        &self.box_obj,
                        "setAllowedOrigin",
                        "(Ljava/lang/String;)V",
                        &[JValue::Object(&js)],
                    );
                }
            }
            "url" => {
                if let Some(s) = value.and_then(JsonValue::as_str) {
                    if let Ok(js) = env.new_string(s) {
                        let _ = env.call_method(
                            &self.box_obj,
                            "setUrl",
                            "(Ljava/lang/String;)V",
                            &[JValue::Object(&js)],
                        );
                    }
                }
            }
            "injectedJavaScript" => {
                let s = value.and_then(JsonValue::as_str).unwrap_or("");
                if let Ok(js) = env.new_string(s) {
                    let _ = env.call_method(
                        &self.box_obj,
                        "setInjectedJavaScript",
                        "(Ljava/lang/String;)V",
                        &[JValue::Object(&js)],
                    );
                }
            }
            _ => {}
        }
    }

    fn destroy(&mut self, env: &mut JNIEnv<'_>) {
        views().remove(&self.view_id);
        let _ = env.call_method(&self.box_obj, "destroy", "()V", &[]);
    }
}

struct Empty {
    view: GlobalRef,
}

impl Empty {
    fn new(context: &ComponentContext) -> Self {
        let view = context
            .with_env(|env| {
                let v = env.new_object(
                    "android/view/View",
                    "(Landroid/content/Context;)V",
                    &[JValue::Object(context.android_context().as_obj())],
                )?;
                env.new_global_ref(v)
            })
            .expect("nsh-trusted-webview: fallback android.view.View");
        Self { view }
    }
}

impl NativeComponent for Empty {
    fn view(&self) -> &GlobalRef {
        &self.view
    }
    fn set_prop(&mut self, _env: &mut JNIEnv<'_>, _name: &str, _value: Option<&JsonValue>) {}
}

fn load_class<'local>(
    env: &mut JNIEnv<'local>,
    context: &JObject<'_>,
) -> nsh::jni::errors::Result<JClass<'local>> {
    let loader = env
        .call_method(context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
        .l()?;
    let name = env.new_string(CLASS)?;
    let cls = env
        .call_method(
            &loader,
            "loadClass",
            "(Ljava/lang/String;)Ljava/lang/Class;",
            &[JValue::Object(&name)],
        )?
        .l()?;
    Ok(JClass::from(cls))
}

fn jstring_to_rust(
    env: &mut JNIEnv<'_>,
    obj: JObject<'_>,
) -> nsh::jni::errors::Result<String> {
    if obj.is_null() {
        return Ok(String::new());
    }
    Ok(env.get_string(&JString::from(obj))?.into())
}

pub(crate) fn available() -> bool {
    let ctx_raw = ndk_context::android_context().context() as jobject;
    nsh::with_env(|env| {
        let ctx = unsafe { JObject::from_raw(ctx_raw) };
        let cls = load_class(env, &ctx)?;
        env.call_static_method(&cls, "isWebMessageListenerSupported", "()Z", &[])?.z()
    })
    .unwrap_or(false)
}

pub(crate) fn monotonic_now_ms() -> i64 {
    let ctx_raw = ndk_context::android_context().context() as jobject;
    nsh::with_env(|env| {
        let ctx = unsafe { JObject::from_raw(ctx_raw) };
        let cls = load_class(env, &ctx)?;
        env.call_static_method(&cls, "monotonicNowMs", "()J", &[])?.j()
    })
    .unwrap_or(0)
}

pub(crate) fn is_lease_current(
    view_id: i64,
    lease_id: &str,
    document_generation: i64,
    origin: &str,
) -> bool {
    let Some(box_obj) = views().get(&view_id).cloned() else {
        return false;
    };
    nsh::with_env(|env| {
        let j_lease = env.new_string(lease_id)?;
        let j_origin = env.new_string(origin)?;
        env.call_method(
            &box_obj,
            "isLeaseCurrent",
            "(Ljava/lang/String;JLjava/lang/String;)Z",
            &[
                JValue::Object(&j_lease),
                JValue::Long(document_generation as jlong),
                JValue::Object(&j_origin),
            ],
        )?
        .z()
    })
    .unwrap_or(false)
}

pub(crate) fn reply(
    view_id: i64,
    lease_id: &str,
    document_generation: i64,
    origin: &str,
    payload: &str,
) -> bool {
    let Some(box_obj) = views().get(&view_id).cloned() else {
        return false;
    };
    nsh::with_env(|env| {
        let j_lease = env.new_string(lease_id)?;
        let j_origin = env.new_string(origin)?;
        let j_payload = env.new_string(payload)?;
        env.call_method(
            &box_obj,
            "reply",
            "(Ljava/lang/String;JLjava/lang/String;Ljava/lang/String;)Z",
            &[
                JValue::Object(&j_lease),
                JValue::Long(document_generation as jlong),
                JValue::Object(&j_origin),
                JValue::Object(&j_payload),
            ],
        )?
        .z()
    })
    .unwrap_or(false)
}

pub(crate) fn retire(view_id: i64) {
    let Some(box_obj) = views().get(&view_id).cloned() else {
        return;
    };
    let _ = nsh::with_env(|env| {
        env.call_method(&box_obj, "retireLeases", "()V", &[]).map(drop)
    });
}

pub(crate) fn navigate(view_id: i64, action: &str, url: &str) {
    let Some(box_obj) = views().get(&view_id).cloned() else {
        return;
    };
    let _ = nsh::with_env(|env| {
        let j_action = env.new_string(action)?;
        let j_url = env.new_string(url)?;
        env.call_method(
            &box_obj,
            "navigate",
            "(Ljava/lang/String;Ljava/lang/String;)V",
            &[JValue::Object(&j_action), JValue::Object(&j_url)],
        )
        .map(drop)
    });
}

pub(crate) fn deliver_notification(origin: &str, title: &str, body: &str, expires_at_ms: i64) -> bool {
    let ctx_raw = ndk_context::android_context().context() as jobject;
    nsh::with_env(|env| {
        let ctx = unsafe { JObject::from_raw(ctx_raw) };
        let cls = load_class(env, &ctx)?;
        let j_origin = env.new_string(origin)?;
        let j_title = env.new_string(title)?;
        let j_body = env.new_string(body)?;
        env.call_static_method(
            &cls,
            "showNotification",
            "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;J)Z",
            &[
                JValue::Object(&ctx),
                JValue::Object(&j_origin),
                JValue::Object(&j_title),
                JValue::Object(&j_body),
                JValue::Long(expires_at_ms as jlong),
            ],
        )?
        .z()
    })
    .unwrap_or(false)
}
