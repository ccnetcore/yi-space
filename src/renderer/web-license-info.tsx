import { useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import type { WebLicense } from '../shared/remote-host';
import './web-license-info.css';

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function WebLicenseInfo({ license }: { license: WebLicense }) {
  const { expiresAt, status } = license;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (expiresAt === null || status !== 'active') return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(interval);
  }, [expiresAt, status]);
  const days = expiresAt === null ? 0 : Math.ceil((expiresAt - now) / 86400000);
  const ending = status === 'active' && days > 0 && days <= 7;
  return (
    <div className={`web-license-info${ending ? ' ending' : ''}`} role="status">
      <CalendarClock size={16} aria-hidden="true" />
      <span>
        YiSpace Web 有效期至：
        {expiresAt === null ? (status === 'expired' ? '已到期' : '永久有效') : dateFormat.format(expiresAt)}
      </span>
      {status === 'active' && days > 0 && (
        <strong>
          {ending && '即将到期 · '}剩余 {days} 天
        </strong>
      )}
      {license.maxDevices && <small>最多 {license.maxDevices} 台主机同时在线</small>}
    </div>
  );
}
