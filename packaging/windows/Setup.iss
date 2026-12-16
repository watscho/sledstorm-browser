[Setup]
AppId=SledStormLauncher
AppName=Sled Storm
AppVersion={#AppRelease}
VersionInfoVersion={#AppRelease}.0
DefaultDirName={localappdata}\Programs\Sled Storm
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
AppMutex=Local\SledStormLauncher
CloseApplications=no
OutputDir={#Candidate}
OutputBaseFilename=SledStorm-{#AppRelease}-win-x64-setup
SetupIconFile={#AppIcon}
UninstallDisplayIcon={app}\SledStorm.exe
Compression=lzma2
SolidCompression=yes
WizardStyle=modern

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Excludes: "portable.flag"; Flags: ignoreversion recursesubdirs

[Icons]
Name: "{autoprograms}\Sled Storm"; Filename: "{app}\SledStorm.exe"; WorkingDir: "{app}"

[Run]
Filename: "{app}\SledStorm.exe"; Description: "Launch Sled Storm"; Flags: postinstall nowait skipifsilent
