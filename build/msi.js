// The .msi's windows. electron-builder's one-click .msi has none at all: opened with a double click it shows nothing while
// it installs, nor says what went wrong. This adds WiX's usual ones to its project: welcome, install, progress and the
// end, or repair and remove when it's installed already. It also installs over the old Setup .exe (1.7.0 or older), which
// uses the same folder: its uninstaller and its entry in Windows' list of apps go, as they would take this one's files.
'use strict';
const fs = require('fs');
const path = require('path');
const { UUID } = require('builder-util-runtime');
const { build, productName, version } = require('../package.json');

const ELECTRON_BUILDER = UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3');     // what the Setup's id is made with
const OLD = UUID.v5(build.appId, ELECTRON_BUILDER);
const go = (dialog, control, to, when, order = 1) => `<Publish Dialog="${dialog}" Control="${control}" Event="NewDialog" Value="${to}" Order="${order}">${when}</Publish>`;

const windows = `
    <Property Id="REINSTALLMODE" Value="amus"/>
    <WixVariable Id="WixUIDialogBmp" Value="${path.join(__dirname, 'msi-side.bmp')}"/>
    <WixVariable Id="WixUIBannerBmp" Value="${path.join(__dirname, 'msi-top.bmp')}"/>
    <Property Id="ARPNOMODIFY" Value="1"/>
    <Property Id="WIXUI_EXITDIALOGOPTIONALCHECKBOX" Value="1"/>
    <Property Id="WIXUI_EXITDIALOGOPTIONALCHECKBOXTEXT" Value="Open ${productName}"/>
    <CustomAction Id="openApp" FileKey="mainExecutable" ExeCommand="" Execute="immediate" Impersonate="yes" Return="asyncNoWait"/>
    <UI Id="Q2SyncUI">
      <TextStyle Id="WixUI_Font_Normal" FaceName="Tahoma" Size="8"/>
      <TextStyle Id="WixUI_Font_Bigger" FaceName="Tahoma" Size="12"/>
      <TextStyle Id="WixUI_Font_Title" FaceName="Tahoma" Size="9" Bold="yes"/>
      <Property Id="DefaultUIFont" Value="WixUI_Font_Normal"/>
      <Property Id="WixUI_Mode" Value="Minimal"/>
      ${['ErrorDlg', 'FatalError', 'FilesInUse', 'MsiRMFilesInUse', 'PrepareDlg', 'ProgressDlg', 'ResumeDlg', 'UserExit'].map(d => `<DialogRef Id="${d}"/>`).join('')}
      ${go('WelcomeDlg', 'Next', 'VerifyReadyDlg', '1')}
      ${go('VerifyReadyDlg', 'Back', 'WelcomeDlg', 'NOT Installed')}
      ${go('VerifyReadyDlg', 'Back', 'MaintenanceTypeDlg', 'Installed', 2)}
      ${go('MaintenanceWelcomeDlg', 'Next', 'MaintenanceTypeDlg', '1')}
      ${go('MaintenanceTypeDlg', 'RepairButton', 'VerifyReadyDlg', '1')}
      ${go('MaintenanceTypeDlg', 'RemoveButton', 'VerifyReadyDlg', '1')}
      ${go('MaintenanceTypeDlg', 'Back', 'MaintenanceWelcomeDlg', '1')}
      <Publish Dialog="ExitDialog" Control="Finish" Event="DoAction" Value="openApp" Order="1">WIXUI_EXITDIALOGOPTIONALCHECKBOX = 1 AND NOT Installed</Publish>
      <Publish Dialog="ExitDialog" Control="Finish" Event="EndDialog" Value="Return" Order="999">1</Publish>
    </UI>
    <UIRef Id="WixUI_Common"/>
`;

// What the old Setup leaves that this one's files don't replace. Whether it's still installed or only half gone doesn't matter.
const oldSetup = `
      <Component Id="OldSetup" Guid="7D0C3B52-6F0E-4C1B-9A53-2F1E8F6F7A10">
        <RegistryValue Root="HKCU" Key="Software\\${productName}" Name="msi" Type="integer" Value="1" KeyPath="yes"/>
        <RemoveRegistryKey Root="HKCU" Key="Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${OLD}" Action="removeOnInstall"/>
        <RemoveRegistryKey Root="HKCU" Key="Software\\${OLD}" Action="removeOnInstall"/>
        <RemoveFile Id="OldUninstaller" Name="Uninstall ${productName}.exe" On="install"/>
        <RemoveFile Id="OldUninstallerIcon" Name="uninstallerIcon.ico" On="install"/>
      </Component>`;

// What the windows say. Someone who opens it again has to see that it's installed, not wonder whether it opened.
const texts = {
  WelcomeDlgTitle: `{\\WixUI_Font_Bigger}${productName} ${version}`,
  WelcomeDlgDescription: `This installs ${productName} ${version}. If you have an earlier version it's replaced, and your settings stay. Close ${productName} first if it's open.`,
  MaintenanceWelcomeDlgTitle: `{\\WixUI_Font_Bigger}${productName} ${version} is already installed`,
  MaintenanceWelcomeDlgDescription: `You don't have to do anything: open ${productName} from the Start menu. To repair or remove it, click Next. Otherwise click Cancel.`,
};

module.exports = async file => {
  const project = fs.readFileSync(file, 'utf8'), at = '    <Directory Id="TARGETDIR"', files = '<ComponentGroup Id="ProductComponents" Directory="APPLICATIONFOLDER">';
  if (project.split(at).length !== 2 || project.split(files).length !== 2) throw new Error('electron-builder’s .msi project has changed: see build/msi.js');
  fs.writeFileSync(file, project.replace(at, () => windows + at).replace(files, () => files + oldSetup));
  // Next to the project, where light.exe runs: package.json names it
  fs.writeFileSync(path.join(path.dirname(file), 'texts.wxl'), `<?xml version="1.0" encoding="utf-8"?>
<WixLocalization Culture="en-us" xmlns="http://wixtoolset.org/schemas/v4/wxl">
${Object.entries(texts).map(([id, text]) => `  <String Id="${id}">${text}</String>`).join('\n')}
</WixLocalization>
`);
};
