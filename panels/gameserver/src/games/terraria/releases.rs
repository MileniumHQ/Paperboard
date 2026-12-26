//! Where the servers come from.
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use fetch::Check;
use serde_json::Value;

use crate::{
    games::{
        Endpoints, Pending,
        release::{self, Releases, Source, service},
    },
    words::Runtime,
};

pub const VANILLA: &str = "vanilla";
pub const MODDED: &str = "tmodloader";
/// Where Windows has the XNA Framework when it's installed there.
const XNA: &str = "Microsoft.NET/assembly/GAC_32/Microsoft.Xna.Framework/v4.0_4.0.0.0__842cf8be1de50553/Microsoft.Xna.Framework.dll";

/// The one from terraria.org.
pub struct Vanilla;
/// tModLoader's own, which is the game with mods.
pub struct Modded;

/// `1.4.5.8` is `1458` there.
fn digits(version: &str) -> String {
    version.replace('.', "")
}

/// The first three are a digit each.
fn version_of(digits: &str) -> Option<String> {
    let is_one = digits.len() >= 3 && digits.bytes().all(|own| own.is_ascii_digit());
    let (first, last) = is_one.then(|| digits.split_at(3))?;
    Some(first.chars().map(String::from).chain((!last.is_empty()).then(|| last.into())).collect::<Vec<_>>().join("."))
}

/// The folder of the archive that this computer needs, and the program in it.
fn parts() -> [&'static str; 2] {
    if cfg!(windows) { ["Windows", "TerrariaServer.exe"] } else { ["Linux", "TerrariaServer.bin.x86_64"] }
}

/// Whether Windows lacks what the game runs on there, which is put beside the program then.
pub fn lacks_xna() -> bool {
    cfg!(windows) && std::env::var_os("SystemRoot").is_none_or(|own| !Path::new(&own).join(XNA).is_file())
}

impl Releases for Vanilla {
    fn software(&self) -> &'static str {
        VANILLA
    }

    fn name(&self) -> &'static str {
        "Terraria"
    }

    fn newest(&self, endpoints: &Endpoints) -> Pending<String> {
        let at = service(endpoints, "terraria").map(|own| format!("{own}/api/get/dedicated-servers-names"));
        Box::pin(async move {
            let all: Vec<String> = fetch::json(&at?).await?;
            let own = all.first().and_then(|own| version_of(own.strip_prefix("terraria-server-")?.strip_suffix(".zip")?));
            own.context("terraria.org names no server")
        })
    }

    /// They come with nothing to check them by.
    fn source(&self, version: &str, endpoints: &Endpoints) -> Pending<Source> {
        let service = service(endpoints, "terraria");
        let address = service.map(|own| format!("{own}/api/download/pc-dedicated-server/terraria-server-{}.zip", digits(version)));
        Box::pin(async move { Ok(Source { address: address?, check: Check::Nothing }) })
    }

    fn runs_on(&self) -> Option<Runtime> {
        if cfg!(target_os = "macos") { Some(Runtime::Linux) } else { lacks_xna().then_some(Runtime::Xna) }
    }

    fn place(&self, version: &str, name: &str) -> Option<String> {
        name.starts_with(&format!("{}/{}/", digits(version), parts()[0])).then(|| name.into())
    }

    fn record(&self, version: &str) -> String {
        format!("{}/manifest.json", digits(version))
    }

    fn program(&self, version: &str) -> String {
        format!("{}/{}", digits(version), parts().join("/"))
    }
}

impl Releases for Modded {
    fn software(&self) -> &'static str {
        MODDED
    }

    fn name(&self) -> &'static str {
        "tModLoader"
    }

    fn newest(&self, endpoints: &Endpoints) -> Pending<String> {
        let at = service(endpoints, "github-api").map(|own| format!("{own}/repos/tModLoader/tModLoader/releases/latest"));
        Box::pin(async move {
            let newest: Value = fetch::json(&at?).await?;
            Ok(newest["tag_name"].as_str().and_then(|own| own.strip_prefix('v')).context("GitHub names no release of tModLoader")?.into())
        })
    }

    fn source(&self, version: &str, endpoints: &Endpoints) -> Pending<Source> {
        const FILE: &str = "tModLoader.zip";
        let at = service(endpoints, "github-api").map(|own| format!("{own}/repos/tModLoader/tModLoader/releases/tags/v{version}"));
        let address = service(endpoints, "github").map(|own| format!("{own}/tModLoader/tModLoader/releases/download/v{version}/{FILE}"));
        Box::pin(async move {
            let release: Value = fetch::json(&at?).await?;
            let file = release["assets"].as_array().and_then(|all| all.iter().find(|own| own["name"] == FILE));
            let sum = file.and_then(|own| own["digest"].as_str()?.strip_prefix("sha256:")).context("GitHub has no checksum of it")?;
            Ok(Source { address: address?, check: Check::Sha256(sum.into()) })
        })
    }

    fn runs_on(&self) -> Option<Runtime> {
        Some(Runtime::Dotnet(8))
    }

    /// All of it is the server.
    fn place(&self, version: &str, name: &str) -> Option<String> {
        Some(format!("tmodloader-{version}/{name}"))
    }

    fn record(&self, version: &str) -> String {
        format!("tmodloader-{version}/manifest.json")
    }

    fn program(&self, version: &str) -> String {
        format!("tmodloader-{version}/tModLoader.dll")
    }
}

/// The program of a server's version, when that's here.
pub fn program(folder: &Path, software: &str, version: &str) -> Result<Option<PathBuf>> {
    let own: &dyn Releases = if software == MODDED { &Modded } else { &Vanilla };
    release::program(own, folder, version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_is_a_digit_at_a_time() {
        for (own, version) in [("1458", "1.4.5.8"), ("14410", "1.4.4.10"), ("145", "1.4.5")] {
            assert_eq!((version_of(own).as_deref(), &*digits(version)), (Some(version), own));
        }
        assert!(["", "14", "14a5"].iter().all(|own| version_of(own).is_none()));
    }
}
