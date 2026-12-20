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
UninstallDisplayIcon={app}\icon.ico
ChangesAssociations=yes

[Languages]
Name: "french"; MessagesFile: "compiler:Languages\French.isl"

[Tasks]
Name: "desktopicon"; Description: "Créer un raccourci sur le Bureau"; GroupDescription: "Raccourcis :"
Name: "autostart"; Description: "Ouvrir SysNest automatiquement avec Windows (réduit dans la barre des tâches)"; GroupDescription: "Démarrage :"; Flags: unchecked

[Files]
Source: "dist-win\SysNest-win32-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "icon.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\SysNest"; Filename: "{app}\SysNest.exe"; IconFilename: "{app}\icon.ico"
Name: "{autodesktop}\SysNest"; Filename: "{app}\SysNest.exe"; IconFilename: "{app}\icon.ico"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "SysNest"; ValueData: """{app}\SysNest.exe"" --hidden"; Flags: uninsdeletevalue; Tasks: autostart

[Run]
Filename: "{app}\SysNest.exe"; Description: "Lancer SysNest"; Flags: nowait postinstall skipifsilent
