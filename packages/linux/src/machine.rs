//! The small Linux as a virtual machine of macOS.
use std::{
    fs::File,
    os::fd::IntoRawFd,
    path::{Path, PathBuf},
};

use anyhow::{Result, anyhow};
use block2::RcBlock;
use objc2::{AnyThread, rc::Retained};
use objc2_foundation::{NSArray, NSDate, NSError, NSFileHandle, NSRunLoop, NSString, NSURL};
#[allow(clippy::wildcard_imports, reason = "all of it is about the machine")]
use objc2_virtualization::*;

use crate::Lacks;

/// How often it's looked whether the machine is still on.
const LOOK: f64 = 0.1;

/// What it's made of.
pub struct Parts {
    pub kernel: PathBuf,
    pub start: PathBuf,
    /// Folders, by the names that it mounts them by, and whether they're only read.
    pub folders: Vec<(String, PathBuf, bool)>,
    /// What's typed for the program and what it prints, and then the same for what's said about it.
    pub lines: [(File, File); 2],
    pub memory: u64,
}

pub fn can() -> Result<(), Lacks> {
    // SAFETY: these only ask the system
    unsafe {
        if !VZVirtualMachine::isSupported() {
            return Err(Lacks::Mac);
        }
        if cfg!(target_arch = "aarch64") && VZLinuxRosettaDirectoryShare::availability() != VZLinuxRosettaAvailability::Installed {
            return Err(Lacks::Rosetta);
        }
    }
    Ok(())
}

fn url(path: &Path) -> Retained<NSURL> {
    NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()))
}

fn said(error: &NSError) -> anyhow::Error {
    let why = error.localizedFailureReason().map(|why| format!(" {why}")).unwrap_or_default();
    anyhow!("{}{why}", error.localizedDescription())
}

/// A port of the machine that prints here and is typed into from here.
fn line(from: Option<File>, to: File) -> Retained<VZSerialPortConfiguration> {
    let handle = |own: File| NSFileHandle::initWithFileDescriptor(NSFileHandle::alloc(), own.into_raw_fd());
    // SAFETY: both are open, and nobody else's anymore
    unsafe {
        let port = VZVirtioConsoleDeviceSerialPortConfiguration::new();
        let (from, to) = (from.map(handle), handle(to));
        let ends = VZFileHandleSerialPortAttachment::initWithFileHandleForReading_fileHandleForWriting(
            VZFileHandleSerialPortAttachment::alloc(),
            from.as_deref(),
            Some(&to),
        );
        port.setAttachment(Some(&ends));
        Retained::into_super(port)
    }
}

fn shared(name: &str, share: &VZDirectoryShare) -> Retained<VZDirectorySharingDeviceConfiguration> {
    // SAFETY: the name is a short one of letters and numbers
    unsafe {
        let own = VZVirtioFileSystemDeviceConfiguration::initWithTag(VZVirtioFileSystemDeviceConfiguration::alloc(), &NSString::from_str(name));
        own.setShare(Some(share));
        Retained::into_super(own)
    }
}

/// Runs it on this thread, which is the program's first, until it's off.
pub fn run(parts: Parts, kernel_says: File) -> Result<()> {
    let Parts { kernel, start, folders, lines, memory } = parts;
    // SAFETY: each is made and used as Apple's documentation says, on one thread, which runs its loop below
    unsafe {
        let own = VZVirtualMachineConfiguration::new();
        let boot = VZLinuxBootLoader::initWithKernelURL(VZLinuxBootLoader::alloc(), &url(&kernel));
        boot.setInitialRamdiskURL(Some(&url(&start)));
        boot.setCommandLine(&NSString::from_str("console=hvc0 quiet loglevel=4 panic=-1"));
        own.setBootLoader(Some(&boot));
        let processors = std::thread::available_parallelism().map_or(1, std::num::NonZero::get);
        own.setCPUCount(processors.min(VZVirtualMachineConfiguration::maximumAllowedCPUCount()));
        own.setMemorySize(memory);
        let [(typed, printed), (told, tells)] = lines;
        let ports = [line(None, kernel_says), line(Some(typed), printed), line(Some(told), tells)];
        own.setSerialPorts(&NSArray::from_retained_slice(&ports));
        let network = VZVirtioNetworkDeviceConfiguration::new();
        network.setAttachment(Some(&VZNATNetworkDeviceAttachment::new()));
        own.setNetworkDevices(&NSArray::from_retained_slice(&[Retained::into_super(network)]));
        own.setEntropyDevices(&NSArray::from_retained_slice(&[Retained::into_super(VZVirtioEntropyDeviceConfiguration::new())]));
        let mut shares: Vec<_> = folders
            .iter()
            .map(|(name, path, is_read)| {
                let folder = VZSharedDirectory::initWithURL_readOnly(VZSharedDirectory::alloc(), &url(path), *is_read);
                shared(name, &VZSingleDirectoryShare::initWithDirectory(VZSingleDirectoryShare::alloc(), &folder))
            })
            .collect();
        if cfg!(target_arch = "aarch64") {
            let translation = VZLinuxRosettaDirectoryShare::initWithError(VZLinuxRosettaDirectoryShare::alloc()).map_err(|error| said(&error))?;
            shares.push(shared("rosetta", &translation));
        }
        own.setDirectorySharingDevices(&NSArray::from_retained_slice(&shares));
        own.validateWithError().map_err(|error| said(&error))?;

        let machine = VZVirtualMachine::initWithConfiguration(VZVirtualMachine::alloc(), &own);
        machine.startWithCompletionHandler(&RcBlock::new(|error: *mut NSError| {
            if let Some(error) = error.as_ref() {
                println!("{:#}", said(error));
            }
        }));
        let turns = NSRunLoop::mainRunLoop();
        while ![VZVirtualMachineState::Stopped, VZVirtualMachineState::Error].contains(&machine.state()) {
            turns.runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(LOOK));
        }
    }
    Ok(())
}
