[Setup]
AppId=ALAS.Modernize.Windows
AppName=ALAS Modernize
AppVersion=1.0
DefaultDirName={localappdata}\Programs\ALAS Modernize
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
AllowNoIcons=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
RestartApplications=no
Compression=lzma2/fast
SolidCompression=yes
OutputBaseFilename=ALAS-Modernize-Setup-x64
UninstallDisplayIcon={app}\alasd.exe

[Files]
Source: "{#BundleDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "open-dashboard.py"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\ALAS Modernize"; Filename: "{app}\toolkit\pythonw.exe"; Parameters: """{app}\open-dashboard.py"""; WorkingDir: "{app}"; IconFilename: "{app}\alasd.exe"

[Run]
Filename: "{app}\toolkit\pythonw.exe"; Parameters: """{app}\open-dashboard.py"""; WorkingDir: "{app}"; Description: "Open ALAS dashboard"; Flags: postinstall nowait skipifsilent
