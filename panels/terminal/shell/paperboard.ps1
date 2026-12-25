if (-not $Global:__pbLoaded) {
$Global:__pbLoaded = $true
# PSReadLine draws the line being typed in the console's output encoding: an
# OEM code page (437) turns what it can't hold into "?", so the console speaks
# UTF-8, as the terminal does
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$Global:__pbRunning = $false
$Global:__pbEsc = [string][char]27
$Global:__pbBel = [string][char]7
$Global:__pbPrompt = $function:prompt

function Global:prompt {
    $ok = $global:?
    $native = $global:LASTEXITCODE
    $marks = ""
    # first, as whoever hears that a command ended may ask where that left it
    $here = $executionContext.SessionState.Path.CurrentLocation
    if ($here.Provider.Name -eq "FileSystem") {
        $parts = ($here.ProviderPath -replace '\\', '/').TrimStart('/') -split '/' | ForEach-Object { [System.Uri]::EscapeDataString($_) }
        $marks += "$Global:__pbEsc]7;file://$([Environment]::MachineName)/$($parts -join '/')$Global:__pbBel"
    }
    if ($Global:__pbRunning) {
        # a cmdlet that fails records an error; a program that fails only
        # sets its exit code
        $code = 0
        if (-not $ok) { if ($Error.Count -eq $Global:__pbErrors -and $native -is [int] -and $native -ne 0) { $code = $native } else { $code = 1 } }
        $marks += "$Global:__pbEsc]133;D;$code$Global:__pbBel"
        $Global:__pbRunning = $false
    }
    $marks += "$Global:__pbEsc]133;A$Global:__pbBel"
    $global:LASTEXITCODE = $native
    $marks + (& $Global:__pbPrompt)
}

if (Get-Command PSConsoleHostReadLine -ErrorAction SilentlyContinue) {
    $Global:__pbReadLine = $function:PSConsoleHostReadLine
    function Global:PSConsoleHostReadLine {
        $line = & $Global:__pbReadLine
        if ($line -and $line.Trim()) {
            $Global:__pbRunning = $true
            $Global:__pbErrors = $Error.Count
            [Console]::Write("$Global:__pbEsc]133;C;cmdline_url=$([System.Uri]::EscapeDataString($line))$Global:__pbBel")
        }
        $line
    }
}
}
