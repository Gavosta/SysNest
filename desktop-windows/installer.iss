#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif

[Setup]
AppId={{7F56D049-A2CF-41E4-AC9F-E0F1186B217D}
AppName=SysNest
AppVersion={#MyAppVersion}
AppPublisher=SysNest
DefaultDirName={autopf}\SysNest
DefaultGroupName=SysNest
OutputDir=release-out
OutputBaseFilename=SysNest-Windows-{#MyAppVersion}-x64
Compression=lzma
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\SysNest.exe

[Languages]
Name: "french"; MessagesFile: "compiler:Languages\French.isl"

[Tasks]
Name: "desktopicon"; Description: "Créer un raccourci sur le Bureau"; GroupDescription: "Raccourcis :"

[Files]
Source: "dist-win\SysNest-win32-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\SysNest"; Filename: "{app}\SysNest.exe"; IconFilename: "{app}\SysNest.exe"
Name: "{autodesktop}\SysNest"; Filename: "{app}\SysNest.exe"; IconFilename: "{app}\SysNest.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\SysNest.exe"; Description: "Lancer SysNest"; Flags: nowait postinstall skipifsilent
