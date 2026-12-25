//! What Windows shows of the program: its icon, name and version.
fn main() {
    const ICON: &str = "../../apps/daemon/src/branding/icon.ico";
    println!("cargo:rerun-if-changed={ICON}");
    if std::env::var_os("CARGO_CFG_WINDOWS").is_some() {
        let mut own = winresource::WindowsResource::new();
        own.set_icon(ICON).set("ProductName", "Paperboard Server").set("FileDescription", "Paperboard Server").set("CompanyName", "Milenium");
        own.compile().expect("Windows' resource compiler");
    }
}
