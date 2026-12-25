//! What Windows shows of the program: its icon, which its windows have too, and its name and version.
fn main() {
    const ICON: &str = "../../apps/paperboard/build/icon.ico";
    println!("cargo:rerun-if-changed={ICON}");
    if std::env::var_os("CARGO_CFG_WINDOWS").is_some() {
        let mut own = winresource::WindowsResource::new();
        own.set_icon(ICON).set("ProductName", "Paperboard").set("FileDescription", "Paperboard").set("CompanyName", "Milenium");
        own.compile().expect("Windows' resource compiler");
    }
}
