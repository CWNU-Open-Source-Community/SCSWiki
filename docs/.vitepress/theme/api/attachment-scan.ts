import type { AdminSubmissionDetail } from '@scswiki/shared/contracts/admin';

export type AdminAttachmentItem = AdminSubmissionDetail['submission']['attachments'][number];

export type AvBadgePresentation = {
  compactLabel: string;
  fullLabel: string;
  engineLabel: string;
  tagClass: '' | 'scs-tag--success' | 'scs-tag--warning' | 'scs-tag--danger';
  canRescan: boolean;
};

export function describeAttachmentAvScan(att: AdminAttachmentItem): AvBadgePresentation {
  const scan = att.scan;
  if (!scan || att.status === 'uploaded' || att.status === 'scanning') {
    return {
      compactLabel: '扫描核验中',
      fullLabel: '正在安全扫描…',
      engineLabel: '扫描中',
      tagClass: '',
      canRescan: false,
    };
  }

  const enginePrefix =
    scan.engine === 'virustotal' ? 'VirusTotal' : scan.engine === 'clamav' ? 'ClamAV' : '';
  const engineLabel =
    scan.engine === 'virustotal'
      ? 'VirusTotal API v3'
      : scan.engine === 'clamav'
        ? 'ClamAV'
        : scan.engine === 'none' || scan.av === 'not_configured'
          ? '未配置'
          : '默认安全引擎';

  if (scan.av === 'clean') {
    if (scan.engine === 'virustotal') {
      const ratio =
        scan.totalEngines !== undefined
          ? `${scan.malicious ?? 0}/${scan.totalEngines} 报毒`
          : (scan.summary ?? '0 报毒');
      const label = `VirusTotal · ${ratio}`;
      return {
        compactLabel: label,
        fullLabel: label,
        engineLabel,
        tagClass: 'scs-tag--success',
        canRescan: false,
      };
    }
    if (scan.engine === 'clamav') {
      return {
        compactLabel: 'ClamAV · 0 报毒',
        fullLabel: 'ClamAV · 安全扫描通过',
        engineLabel,
        tagClass: 'scs-tag--success',
        canRescan: false,
      };
    }
    return {
      compactLabel: '安全扫描通过',
      fullLabel: '安全扫描通过',
      engineLabel,
      tagClass: 'scs-tag--success',
      canRescan: false,
    };
  }

  if (scan.av === 'suspicious') {
    const prefix = enginePrefix || '病毒扫描';
    const detail = scan.suspicious ? `发现 ${scan.suspicious} 项可疑` : '发现可疑特征';
    const label = `${prefix} · ${detail}`;
    return {
      compactLabel: label,
      fullLabel: label,
      engineLabel,
      tagClass: 'scs-tag--warning',
      canRescan: att.status === 'quarantined',
    };
  }

  if (scan.av === 'rate_limited') {
    const prefix = enginePrefix || '病毒扫描';
    return {
      compactLabel: `${prefix} · 扫描受限`,
      fullLabel: `${prefix} · 配额受限降级`,
      engineLabel,
      tagClass: 'scs-tag--warning',
      canRescan: att.status === 'quarantined',
    };
  }

  if (scan.av === 'scan_timeout') {
    const prefix = enginePrefix || '病毒扫描';
    return {
      compactLabel: `${prefix} · 扫描超时`,
      fullLabel: `${prefix} · 扫描超时降级`,
      engineLabel,
      tagClass: 'scs-tag--warning',
      canRescan: att.status === 'quarantined',
    };
  }

  if (scan.av === 'scan_error') {
    const prefix = enginePrefix || '病毒扫描';
    return {
      compactLabel: `${prefix} · 扫描异常`,
      fullLabel: `${prefix} · 扫描异常降级`,
      engineLabel,
      tagClass: 'scs-tag--warning',
      canRescan: att.status === 'quarantined',
    };
  }

  return {
    compactLabel: '未配置病毒引擎',
    fullLabel: '未配置病毒引擎',
    engineLabel: '未配置',
    tagClass: 'scs-tag--warning',
    canRescan: att.status === 'quarantined',
  };
}
