import React, { useMemo } from 'react';
import { encode } from 'uqr';

/**
 * A QR code for an invite link, drawn as one SVG path: sharp at any size and on any screen.
 * Always dark on white with a quiet border, whatever the theme, so every camera can read it.
 * (Loaded only when shown.)
 */
const FriendQrCode: React.FC<{ value: string; label: string; size?: number }> = ({
  value,
  label,
  size = 196,
}) => {
  const { path, cells } = useMemo(() => {
    const qr = encode(value, { ecc: 'M', border: 0 });
    let d = '';
    qr.data.forEach((row, y) => {
      let x = 0;
      while (x < row.length) {
        if (!row[x]) {
          x++;
          continue;
        }
        const start = x;
        while (x < row.length && row[x]) x++;
        d += `M${start} ${y}h${x - start}v1h${start - x}z`;
      }
    });
    return { path: d, cells: qr.size };
  }, [value]);

  const quiet = 3;
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`${-quiet} ${-quiet} ${cells + quiet * 2} ${cells + quiet * 2}`}
      shapeRendering="crispEdges"
      className="rounded-xl bg-white"
    >
      <rect x={-quiet} y={-quiet} width={cells + quiet * 2} height={cells + quiet * 2} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
};

export default FriendQrCode;
