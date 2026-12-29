// The .msi's windows. electron-builder's one-click .msi has none at all: opened with a double click it shows nothing while
// it installs, nor says what went wrong. This adds WiX's usual ones to its project: welcome, install, progress and the
// end, or repair and remove when it's installed already. It also stops where the old Setup .exe (1.7.0 or older) is
// still installed: both use the same folder, so removing that one afterwards would take this one's files.
'use strict';
const fs = require('fs');
const path = require('path');
const { UUID } = require('builder-util-runtime');
const { build, productName } = require('../package.json');

const ELECTRON_BUILDER = UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3');     // what the Setup's id is made with
const go = (dialog, control, to, when, order = 1) => `<Publish Dialog="${dialog}" Control="${control}" Event="NewDialog" Value="${to}" Order="${order}">${when}</Publish>`;

const windows = `
    <Property Id="OLDSETUP">
      <RegistrySearch Id="OldSetup" Root="HKCU" Key="Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${UUID.v5(build.appId, ELECTRON_BUILDER)}" Name="UninstallString" Type="raw"/>
    </Property>
    <Condition Message="An older ${productName} is installed. Remove it first in Settings, Apps, and open this again. Your settings stay.">Installed OR NOT OLDSETUP</Condition>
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

module.exports = async file => {
  const project = fs.readFileSync(file, 'utf8'), at = '    <Directory Id="TARGETDIR"';
  if (project.split(at).length !== 2) throw new Error('electron-builder’s .msi project has changed: see build/msi.js');
  fs.writeFileSync(file, project.replace(at, () => windows + at));
};
