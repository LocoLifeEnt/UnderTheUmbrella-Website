[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateNotNullOrEmpty()]
    [string] $Url
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$parsedUrl = $null
if (-not [System.Uri]::TryCreate($Url, [System.UriKind]::Absolute, [ref] $parsedUrl)) {
    throw 'URL must be an absolute http:// or https:// URL.'
}

if ($parsedUrl.Scheme -notin @('http', 'https')) {
    throw 'URL must use the http:// or https:// scheme.'
}

$localChromePath = $null
if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    $localChromePath = Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'
}

$chromeCandidates = @(
    'C:\Program Files\Google\Chrome\Application\chrome.exe'
    'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe'
    $localChromePath
)

$chromePath = $null
foreach ($candidate in $chromeCandidates) {
    if (-not [string]::IsNullOrWhiteSpace($candidate) -and
        (Test-Path -LiteralPath $candidate -PathType Leaf)) {
        $chromePath = $candidate
        break
    }
}

if (-not $chromePath) {
    throw 'Google Chrome was not found in the supported system or per-user installation paths.'
}

try {
    Start-Process -FilePath $chromePath -ArgumentList @('--new-window', $Url) | Out-Null
} catch {
    throw 'Google Chrome was found, but the URL could not be opened.'
}

# Do not emit the URL: authorization URLs may contain tokens, codes, or secret query parameters.
Write-Output "Chrome path: $chromePath"
Write-Output 'Result: URL opened in a new Google Chrome window.'
