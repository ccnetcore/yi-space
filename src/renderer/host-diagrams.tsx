import type { HostMode } from '../shared/remote-host';

export function HostModeDiagram({ type }: { type: HostMode }) {
  if (type === 'web') {
    return (
      <svg className="host-diagram-svg" viewBox="0 0 420 110" fill="none" role="img" aria-label="本机与浏览器分别连接 YiSpace Web 服务">
        <path d="M106 58H157M263 58H314" className="hd-track" />
        <path d="M106 58H157M314 58H263" className="hd-flow-forward hd-green" />
        <path d="M150 53L157 58L150 63M270 53L263 58L270 63" className="hd-icon-stroke" />
        <text x="132" y="47" textAnchor="middle" className="hd-zone-label">WSS</text>
        <text x="289" y="47" textAnchor="middle" className="hd-zone-label">登录</text>
        <rect x="12" y="30" width="94" height="56" rx="11" className="hd-node" />
        <path d="M46 42H72V59H46ZM53 63H65" className="hd-icon-stroke" />
        <text x="59" y="77" textAnchor="middle" className="hd-node-title">本机 YiSpace</text>
        <rect x="157" y="22" width="106" height="72" rx="13" className="hd-node hd-node-active" />
        <circle cx="210" cy="48" r="12" className="hd-icon-stroke" />
        <path d="M198 48H222M210 36Q200 48 210 60Q220 48 210 36" className="hd-icon-stroke" />
        <text x="210" y="78" textAnchor="middle" className="hd-node-title">YiSpace Web</text>
        <rect x="314" y="30" width="94" height="56" rx="11" className="hd-node" />
        <path d="M348 42H374V62H348ZM348 48H374" className="hd-icon-stroke" />
        <text x="361" y="77" textAnchor="middle" className="hd-node-title">浏览器</text>
      </svg>
    );
  }
  if (type === 'connect') {
    return (
      <svg
        className="host-diagram-svg"
        viewBox="0 0 420 128"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="主动直连其他 YiSpace 主机示意图"
      >
        {/* Direct protocol zone */}
        <rect
          x="16"
          y="10"
          width="388"
          height="108"
          rx="14"
          className="hd-lan-zone"
          strokeDasharray="5 5"
        />
        <text x="210" y="27" textAnchor="middle" className="hd-zone-label">
          主动直连 · 局域网 / 公网 / 反代 WSS 统一协议
        </text>

        {/* Direct Connection Line */}
        <line x1="126" y1="68" x2="288" y2="68" className="hd-track" />
        <line x1="126" y1="68" x2="288" y2="68" className="hd-flow-forward hd-green" />
        <line x1="288" y1="68" x2="126" y2="68" className="hd-flow-reverse hd-green" />
        <path d="M281 63L288 68L281 73" className="hd-icon-stroke hd-green" />

        {/* Animated data packets */}
        <circle r="4" cy="68" className="hd-packet hd-packet-r hd-green-fill" />
        <circle r="3.5" cy="68" className="hd-packet hd-packet-l hd-green-fill" />

        {/* Center label pill */}
        <rect x="155" y="55" width="104" height="24" rx="12" className="hd-pill hd-pill-active" />
        <text x="207" y="71" textAnchor="middle" className="hd-pill-text hd-pill-text-active">
          YSRP 协议直连
        </text>

        {/* Left Node: Local Desktop */}
        <g transform="translate(32, 41)">
          <rect width="94" height="58" rx="10" className="hd-node hd-node-active" />
          <rect x="32" y="9" width="30" height="18" rx="3" className="hd-icon-stroke" />
          <line x1="40" y1="31" x2="54" y2="31" className="hd-icon-stroke" />
          <text x="47" y="44" textAnchor="middle" className="hd-node-title">
            本机 YiSpace
          </text>
          <text x="47" y="54" textAnchor="middle" className="hd-zone-label">
            发起连接
          </text>
        </g>

        {/* Right Node: Remote Host (Win / Linux) */}
        <g transform="translate(290, 41)">
          <rect width="98" height="58" rx="10" className="hd-node hd-node-active" />
          <rect x="33" y="9" width="32" height="9" rx="2.5" className="hd-icon-stroke" />
          <rect x="33" y="21" width="32" height="9" rx="2.5" className="hd-icon-stroke" />
          <circle cx="39" cy="13.5" r="1.4" className="hd-green-fill" />
          <circle cx="39" cy="25.5" r="1.4" className="hd-green-fill" />
          <text x="49" y="44" textAnchor="middle" className="hd-node-title">
            其他 YiSpace
          </text>
          <text x="49" y="54" textAnchor="middle" className="hd-zone-label">
            Win / Linux
          </text>
        </g>
      </svg>
    );
  }

  if (type === 'expose') {
    return (
      <svg
        className="host-diagram-svg"
        viewBox="0 0 420 128"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="开放当前 YiSpace 主机供其他设备连接示意图"
      >
        {/* Expose zone */}
        <rect
          x="16"
          y="10"
          width="388"
          height="108"
          rx="14"
          className="hd-zone hd-zone-blue"
          strokeDasharray="5 5"
        />
        <text x="210" y="27" textAnchor="middle" className="hd-zone-label">
          开放监听 · 接收其他 YiSpace 安全接入本机空间
        </text>

        {/* Inbound Connection Line */}
        <line x1="126" y1="68" x2="288" y2="68" className="hd-track" />
        <line x1="126" y1="68" x2="288" y2="68" className="hd-flow-forward hd-blue" />
        <line x1="288" y1="68" x2="126" y2="68" className="hd-flow-reverse hd-blue" />
        <path d="M281 63L288 68L281 73" className="hd-icon-stroke hd-blue" />

        {/* Animated data packets */}
        <circle r="4" cy="68" className="hd-packet hd-packet-r hd-blue-fill" />
        <circle r="3.5" cy="68" className="hd-packet hd-packet-l hd-blue-fill" />

        {/* Center pill */}
        <rect x="151" y="55" width="112" height="24" rx="12" className="hd-pill hd-pill-blue" />
        <text x="207" y="71" textAnchor="middle" className="hd-pill-text hd-pill-text-active">
          一次性配对码授权
        </text>

        {/* Left Node: Other Clients */}
        <g transform="translate(32, 41)">
          <rect width="94" height="58" rx="10" className="hd-node" />
          <rect x="32" y="9" width="30" height="18" rx="3" className="hd-icon-stroke" />
          <line x1="27" y1="30" x2="67" y2="30" className="hd-icon-stroke" />
          <text x="47" y="44" textAnchor="middle" className="hd-node-title">
            其他 YiSpace
          </text>
          <text x="47" y="54" textAnchor="middle" className="hd-zone-label">
            桌面端 / CLI
          </text>
        </g>

        {/* Right Node: Current Host Server */}
        <g transform="translate(290, 41)">
          <rect width="98" height="58" rx="10" className="hd-node hd-node-blue" />
          <rect x="33" y="9" width="32" height="9" rx="2.5" className="hd-icon-stroke" />
          <rect x="33" y="21" width="32" height="9" rx="2.5" className="hd-icon-stroke" />
          <circle cx="39" cy="13.5" r="1.4" className="hd-blue-fill" />
          <circle cx="39" cy="25.5" r="1.4" className="hd-blue-fill" />
          <text x="49" y="44" textAnchor="middle" className="hd-node-title">
            当前 YiSpace
          </text>
          <text x="49" y="54" textAnchor="middle" className="hd-zone-label">
            开放监听端口
          </text>
        </g>
      </svg>
    );
  }

  if (type === 'nat') {
    return (
      <svg
        className="host-diagram-svg"
        viewBox="0 0 420 128"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="YiSpace Nat 桥接穿透示意图"
      >
        {/* Left & Right Home NAT zones */}
        <rect x="14" y="34" width="108" height="82" rx="12" className="hd-zone" strokeDasharray="4 4" />
        <text x="68" y="49" textAnchor="middle" className="hd-zone-label">
          家用网络 A
        </text>
        <rect x="298" y="34" width="108" height="82" rx="12" className="hd-zone" strokeDasharray="4 4" />
        <text x="352" y="49" textAnchor="middle" className="hd-zone-label">
          家用网络 B
        </text>

        {/* Curved bridge paths */}
        <path d="M 110 78 C 142 78, 146 38, 174 38" className="hd-track" />
        <path d="M 110 78 C 142 78, 146 38, 174 38" className="hd-flow-forward hd-amber" />
        <path d="M 246 38 C 274 38, 278 78, 310 78" className="hd-track" />
        <path d="M 246 38 C 274 38, 278 78, 310 78" className="hd-flow-forward hd-amber" />

        {/* Center YiSpace Nat Relay Hub */}
        <g transform="translate(154, 12)">
          <rect width="112" height="52" rx="12" className="hd-node hd-node-hub" />
          <circle cx="56" cy="20" r="8" className="hd-hub-pulse" />
          <circle cx="56" cy="20" r="4" className="hd-amber-fill" />
          <text x="56" y="42" textAnchor="middle" className="hd-node-title">
            YiSpace Nat 桥接
          </text>
        </g>

        {/* Bottom description tag */}
        <rect x="150" y="88" width="120" height="22" rx="11" className="hd-pill" />
        <text x="210" y="103" textAnchor="middle" className="hd-pill-text">
          免公网 IP 自动穿透
        </text>

        {/* Left Node */}
        <g transform="translate(26, 58)">
          <rect width="84" height="48" rx="9" className="hd-node" />
          <rect x="28" y="8" width="28" height="17" rx="3" className="hd-icon-stroke" />
          <text x="42" y="39" textAnchor="middle" className="hd-node-title">
            本机 YiSpace
          </text>
        </g>

        {/* Right Node */}
        <g transform="translate(310, 58)">
          <rect width="84" height="48" rx="9" className="hd-node" />
          <rect x="28" y="8" width="28" height="17" rx="3" className="hd-icon-stroke" />
          <text x="42" y="39" textAnchor="middle" className="hd-node-title">
            远端 YiSpace
          </text>
        </g>
      </svg>
    );
  }

  // cloud
  return (
    <svg
      className="host-diagram-svg"
      viewBox="0 0 420 128"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="YiSpace Cloud 官方云端直连示意图"
    >
      {/* Direct Cloud Channel */}
      <line x1="126" y1="64" x2="262" y2="64" className="hd-track" />
      <line x1="126" y1="64" x2="262" y2="64" className="hd-flow-forward hd-purple" />

      <rect x="152" y="52" width="84" height="24" rx="12" className="hd-pill" />
      <text x="194" y="68" textAnchor="middle" className="hd-pill-text">
        一键云端直连
      </text>

      {/* Left Client Node */}
      <g transform="translate(36, 38)">
        <rect width="90" height="52" rx="10" className="hd-node" />
        <rect x="30" y="9" width="30" height="18" rx="3" className="hd-icon-stroke" />
        <line x1="25" y1="30" x2="65" y2="30" className="hd-icon-stroke" />
        <text x="45" y="44" textAnchor="middle" className="hd-node-title">
          你的设备
        </text>
      </g>

      {/* Right Official Cloud Cluster */}
      <g transform="translate(262, 22)">
        <rect width="128" height="84" rx="14" className="hd-node hd-node-cloud" />
        <circle cx="64" cy="34" r="18" className="hd-cloud-aura" />
        <path
          d="M 50 40 H 78 A 8 8 0 0 0 79 24.5 A 12 12 0 0 0 56 21.5 A 9.5 9.5 0 0 0 50 40 Z"
          className="hd-icon-stroke hd-purple"
        />
        <text x="64" y="62" textAnchor="middle" className="hd-node-title">
          YiSpace Cloud
        </text>
        <text x="64" y="75" textAnchor="middle" className="hd-zone-label">
          官方远程托管实例
        </text>
      </g>
    </svg>
  );
}
