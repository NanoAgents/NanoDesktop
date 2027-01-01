//! Runs a host script in a site view: WebView2 isolated world or WebKitGTK script world.

use std::time::Duration;

use serde_json::Value;
use tauri::{Runtime, Webview};
use tokio::sync::oneshot;

const SCRIPT: &str = include_str!("page.js");
const LIMIT: Duration = Duration::from_secs(20);
#[cfg(target_os = "linux")]
const WORLD: &str = "nano-agent";

/// The script world of one read document. Element refs live only there.
#[derive(Clone, Copy)]
pub(super) struct World {
    #[cfg(windows)]
    context: i64,
}

fn expression(request: &Value) -> String {
    format!("{SCRIPT}({request})")
}

async fn receive<T>(
    receiver: oneshot::Receiver<Result<T, &'static str>>,
) -> Result<T, &'static str> {
    tokio::time::timeout(LIMIT, receiver)
        .await
        .map_err(|_| "page-unresponsive")?
        .map_err(|_| "page-closed")?
}

#[cfg(windows)]
pub(crate) async fn devtools<R: Runtime>(
    view: &Webview<R>,
    method: &'static str,
    args: Value,
    still_valid: impl Fn() -> bool + Send + 'static,
) -> Result<Value, &'static str> {
    use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR};

    let (send, receiver) = oneshot::channel();
    view.with_webview(move |platform| {
        if send.is_closed() || !still_valid() {
            return;
        }
        // COM controller, command and completion all run on the WebView thread.
        unsafe {
            let Ok(core) = platform.controller().CoreWebView2() else {
                return;
            };
            let method = CoTaskMemPWSTR::from(method);
            let args = args.to_string();
            let args = CoTaskMemPWSTR::from(args.as_str());
            let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |status, json| {
                    let result = status.map_err(|_| "protocol-unavailable").and_then(|()| {
                        serde_json::from_str(&json).map_err(|_| "protocol-unavailable")
                    });
                    let _ = send.send(result);
                    Ok(())
                },
            ));
            let _ = core.CallDevToolsProtocolMethod(
                *method.as_ref().as_pcwstr(),
                *args.as_ref().as_pcwstr(),
                &done,
            );
        }
    })
    .map_err(|_| "page-closed")?;
    receive(receiver).await
}

#[cfg(windows)]
impl World {
    pub(super) async fn create<R: Runtime>(view: &Webview<R>) -> Result<Self, &'static str> {
        use serde_json::json;
        let tree = devtools(view, "Page.getFrameTree", json!({}), || true).await?;
        let frame = tree
            .pointer("/frameTree/frame/id")
            .and_then(Value::as_str)
            .ok_or("page-changed")?;
        let created = devtools(
            view,
            "Page.createIsolatedWorld",
            json!({"frameId": frame, "worldName": "nano-agent"}),
            || true,
        )
        .await?;
        let context = created
            .get("executionContextId")
            .and_then(Value::as_i64)
            .ok_or("protocol-unavailable")?;
        Ok(Self { context })
    }

    /// `still_valid` is asked on the WebView thread; a refusal runs nothing.
    pub(super) async fn run<R: Runtime>(
        self,
        view: &Webview<R>,
        request: &Value,
        still_valid: impl Fn() -> bool + Send + 'static,
    ) -> Result<Value, &'static str> {
        let reply = devtools(
            view,
            "Runtime.evaluate",
            serde_json::json!({
                "expression": expression(request),
                "contextId": self.context,
                "returnByValue": true,
                "silent": true,
            }),
            still_valid,
        )
        .await
        .map_err(|_| "page-changed")?;
        reply
            .pointer("/result/value")
            .and_then(Value::as_str)
            .and_then(|text| serde_json::from_str(text).ok())
            .ok_or("page-changed")
    }
}

/// Loads an address if `still_valid` holds on the WebView thread.
pub(super) fn navigate<R: Runtime>(
    view: &Webview<R>,
    url: tauri::Url,
    still_valid: impl Fn() -> bool + Send + 'static,
) -> tauri::Result<()> {
    view.with_webview(move |platform| {
        if !still_valid() {
            return;
        }
        #[cfg(windows)]
        // The dispatcher runs this call on the controller's UI thread.
        unsafe {
            if let Ok(core) = platform.controller().CoreWebView2() {
                let url = webview2_com::CoTaskMemPWSTR::from(url.as_str());
                let _ = core.Navigate(*url.as_ref().as_pcwstr());
            }
        }
        #[cfg(target_os = "linux")]
        {
            use webkit2gtk::WebViewExt;
            platform.inner().load_uri(url.as_str());
        }
    })
}

#[cfg(windows)]
pub(super) async fn screenshot<R: Runtime>(view: &Webview<R>) -> Result<String, &'static str> {
    let reply = devtools(
        view,
        "Page.captureScreenshot",
        serde_json::json!({"format": "png"}),
        || true,
    )
    .await?;
    reply
        .get("data")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or("capture-failed")
}

/// WebKitGTK can discard an evaluate-only world between calls. Registering a
/// no-op user script retains the named world for this view without exposing
/// refs to the site. Navigation still creates a fresh document global.
#[cfg(target_os = "linux")]
pub(in crate::site_browser) fn retain_world(view: &webkit2gtk::WebView) -> tauri::Result<()> {
    use webkit2gtk::{
        UserContentInjectedFrames, UserContentManagerExt, UserScript, UserScriptInjectionTime,
        WebViewExt,
    };
    let manager = view
        .user_content_manager()
        .ok_or(tauri::Error::WebviewNotFound)?;
    manager.add_script(&UserScript::for_world(
        "void 0",
        UserContentInjectedFrames::TopFrame,
        UserScriptInjectionTime::Start,
        WORLD,
        &[],
        &[],
    ));
    Ok(())
}

#[cfg(all(test, target_os = "linux"))]
mod native_tests;

#[cfg(target_os = "linux")]
impl World {
    pub(super) async fn create<R: Runtime>(_view: &Webview<R>) -> Result<Self, &'static str> {
        Ok(Self {})
    }

    /// `still_valid` is asked on the WebView thread; a refusal runs nothing.
    pub(super) async fn run<R: Runtime>(
        self,
        view: &Webview<R>,
        request: &Value,
        still_valid: impl Fn() -> bool + Send + 'static,
    ) -> Result<Value, &'static str> {
        use gtk::gio;
        use javascriptcore::ValueExt;
        use webkit2gtk::WebViewExt;

        let script = expression(request);
        let (send, receiver) = oneshot::channel();
        view.with_webview(move |platform| {
            if send.is_closed() || !still_valid() {
                return;
            }
            platform.inner().evaluate_javascript(
                &script,
                Some(WORLD),
                None,
                None::<&gio::Cancellable>,
                move |result| {
                    let _ = send.send(
                        result
                            .map(|value| value.to_str().to_string())
                            .map_err(|_| "page-changed"),
                    );
                },
            );
        })
        .map_err(|_| "page-closed")?;
        serde_json::from_str(&receive(receiver).await?).map_err(|_| "page-changed")
    }
}

#[cfg(target_os = "linux")]
pub(super) async fn screenshot<R: Runtime>(view: &Webview<R>) -> Result<String, &'static str> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use gtk::{gio, prelude::WidgetExt};
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};

    let (send, receiver) = oneshot::channel();
    view.with_webview(move |platform| {
        let inner = platform.inner();
        let size = inner.allocation();
        inner.snapshot(
            SnapshotRegion::Visible,
            SnapshotOptions::NONE,
            None::<&gio::Cancellable>,
            move |result| {
                let png = result
                    .ok()
                    .and_then(|surface| {
                        gtk::gdk::pixbuf_get_from_surface(
                            &surface,
                            0,
                            0,
                            size.width(),
                            size.height(),
                        )
                    })
                    .and_then(|pixels| pixels.save_to_bufferv("png", &[]).ok())
                    .map(|png| STANDARD.encode(png))
                    .ok_or("capture-failed");
                let _ = send.send(png);
            },
        );
    })
    .map_err(|_| "page-closed")?;
    receive(receiver).await
}
