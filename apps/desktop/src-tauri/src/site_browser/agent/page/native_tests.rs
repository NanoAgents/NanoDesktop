//! Run alone under xvfb-run: GTK must stay on the thread that initialized it.
use super::{WORLD, expression, retain_world};
use gtk::{glib, prelude::*};
use javascriptcore::ValueExt;
use serde_json::{Value, json};
use std::time::Duration;
use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebView, WebViewExt};

async fn eval(view: &WebView, script: &str, world: Option<&str>) -> String {
    view.evaluate_javascript_future(script, world, None)
        .await
        .expect("evaluate")
        .to_str()
        .to_string()
}

async fn run(view: &WebView, request: Value) -> Value {
    // Distinct WebKit calls, not several expressions in one JS evaluation.
    glib::timeout_future(Duration::from_millis(50)).await;
    serde_json::from_str(&eval(view, &expression(&request), Some(WORLD)).await).expect("reply")
}

async fn load(view: &WebView) {
    view.load_html(
        r#"<!doctype html><input aria-label="Запрос" oninput="document.title=this.value">
        <button onclick="this.textContent='clicked'">Search</button>
        <input type=password value=fixture><aside></aside>"#,
        None,
    );
    wait_loaded(view).await;
}

async fn wait_loaded(view: &WebView) {
    for _ in 0..200 {
        glib::timeout_future(Duration::from_millis(25)).await;
        if !view.is_loading() {
            return;
        }
    }
    panic!("local page did not load");
}

#[test]
#[ignore = "requires GTK; run alone with xvfb-run"]
fn browser_world_survives_actions_but_not_navigation() {
    gtk::init().expect("GTK display");
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    let view = WebView::new();
    webkit2gtk::SettingsExt::set_enable_page_cache(
        &WebViewExt::settings(&view).expect("settings"),
        true,
    );
    window.add(&view);
    window.show_all();
    retain_world(&view).expect("retain world");
    glib::MainContext::default().block_on(async {
        load(&view).await;
        let read = run(&view, json!({"op":"read","nonce":"one"})).await;
        assert_eq!(read["elements"][0]["label"], "Запрос");
        assert_eq!(read["elements"][2]["secret"], true);
        assert_eq!(eval(&view, "document.querySelector('aside').textContent='updated'; typeof globalThis.nanoAgent", None).await, "undefined");
        let click = json!({"op":"click","nonce":"one","ref":2});
        let fill = json!({"op":"type","nonce":"one","ref":1,"text":"частотность"});
        assert_eq!(run(&view, fill.clone()).await["ok"], true);
        assert_eq!(run(&view, click.clone()).await["ok"], true);
        assert_eq!(eval(&view, "document.title + ':' + document.querySelector('button').textContent", None).await, "частотность:clicked");
        let visibility = "getComputedStyle(document.querySelector('[type=password]')).visibility";
        assert_eq!(run(&view, json!({"op":"mask"})).await["ok"], true);
        assert_eq!(eval(&view, visibility, None).await, "hidden");
        let image = view.snapshot_future(SnapshotRegion::Visible, SnapshotOptions::NONE).await.expect("snapshot");
        assert!(image.status().is_ok());
        assert_eq!(run(&view, json!({"op":"unmask"})).await["ok"], true);
        assert_eq!(eval(&view, visibility, None).await, "visible");
        eval(&view, "const field=document.querySelector('input'); field.replaceWith(field.cloneNode()); 'done'", None).await;
        assert_eq!(run(&view, fill).await["error"], "stale");
        run(&view, json!({"op":"mask"})).await;
        load(&view).await;
        assert_eq!(run(&view, click).await["error"], "stale");
        assert_eq!(run(&view, json!({"op":"unmask"})).await["error"], "page-changed");

        // Real history entries (load_html alone doesn't create these).
        let dir = tempfile::tempdir().expect("fixture");
        let mut urls = Vec::new();
        for name in ["a", "b"] {
            let path = dir.path().join(format!("{name}.html"));
            std::fs::write(&path, format!("<title>{name}</title><script>onpageshow=e=>window.restored=e.persisted</script><button onclick='document.title=1'>Go</button>")).expect("page");
            urls.push(tauri::Url::from_file_path(path).expect("url"));
        }
        for (index, url) in urls.iter().enumerate() {
            view.load_uri(url.as_str());
            wait_loaded(&view).await;
            assert_eq!(run(&view, json!({"op":"read","nonce":index})).await["elements"][0]["label"], "Go");
        }
        assert!(view.can_go_back());
        view.go_back();
        wait_loaded(&view).await;
        assert_eq!(eval(&view, "document.title", None).await, "a");
        assert_eq!(eval(&view, "window.restored", None).await, "true", "Back must restore from BFCache");
        assert_eq!(run(&view, json!({"op":"click","nonce":0,"ref":1})).await["error"], "stale");
        view.go_forward();
        wait_loaded(&view).await;
        assert_eq!(eval(&view, "document.title", None).await, "b");
        assert_eq!(eval(&view, "window.restored", None).await, "true", "Forward must restore from BFCache");
        assert_eq!(run(&view, json!({"op":"click","nonce":1,"ref":1})).await["error"], "stale");
    });
    window.close();
}
