#ifndef MyAppVersion
  #define MyAppVersion "1.8.2"
#endif

#ifndef StageDir
  #define StageDir "..\.build\desktop\package"
#endif

#ifndef IconFile
  #define IconFile "icon.ico"
#endif

#define MyAppName "FocusBox Desktop"
#define MyAppPublisher "FocusBox"
#define MyAppURL "https://github.com/nickkk333/focusbox"
#define MyAppExeName "FocusBoxDesktop.exe"
#define MyTrayExeName "FocusBoxTray.exe"

[Setup]
AppId={{AB669F47-C0EA-4091-923C-D541D49A13EF}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}/releases
DefaultDirName={localappdata}\Programs\FocusBox
DefaultGroupName=FocusBox
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputBaseFilename=focusbox-desktop-setup-{#MyAppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\{#MyTrayExeName}
CloseApplications=force
CloseApplicationsFilter={#MyAppExeName},{#MyTrayExeName}
RestartApplications=no
VersionInfoVersion={#MyAppVersion}
VersionInfoProductName={#MyAppName}
VersionInfoDescription={#MyAppName} Installer
VersionInfoCompany={#MyAppPublisher}
VersionInfoCopyright=MIT License
DisableWelcomePage=no

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional icons:"; Flags: unchecked

[Files]
Source: "{#StageDir}\{#MyAppExeName}"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\{#MyTrayExeName}"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\public\*"; DestDir: "{app}\public"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\README.txt"; DestDir: "{app}"; Flags: ignoreversion

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "FocusBoxDesktop"; Flags: deletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "FocusBoxTray"; ValueData: """{app}\{#MyTrayExeName}"""; Flags: uninsdeletevalue

[Icons]
Name: "{userprograms}\FocusBox Desktop"; Filename: "{app}\{#MyTrayExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\{#MyTrayExeName}"
Name: "{userdesktop}\FocusBox Desktop"; Filename: "{app}\{#MyTrayExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\{#MyTrayExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyTrayExeName}"; Description: "Start FocusBox Desktop"; Flags: nowait
Filename: "{app}\{#MyTrayExeName}"; Parameters: "--open"; Description: "Open FocusBox in browser"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/IM {#MyTrayExeName} /F"; Flags: runhidden; RunOnceId: "StopFocusBoxTray"
Filename: "{sys}\taskkill.exe"; Parameters: "/IM {#MyAppExeName} /F"; Flags: runhidden; RunOnceId: "StopFocusBox"

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM FocusBoxTray.exe /F', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM FocusBoxDesktop.exe /F', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Result := '';
end;
