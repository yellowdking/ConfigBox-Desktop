import React, { useMemo } from 'react';
import { generateQrMatrix } from '../../utils/qrCode';

export const QrCodeSvg: React.FC<{ value: string; size?: number }> = ({
  value,
  size = 184,
}) => {
  const quiet = 4;
  const { dim, pathData, err } = useMemo(() => {
    if (!value) return { dim: 0, pathData: '', err: '二维码为空' };
    try {
      const matrix = generateQrMatrix(value);
      const parts: string[] = [];
      for (let r = 0; r < matrix.length; r++) {
        const row = matrix[r];
        let c = 0;
        while (c < row.length) {
          if (!row[c]) {
            c++;
            continue;
          }
          const start = c;
          while (c < row.length && row[c]) c++;
          parts.push(`M${start + quiet} ${r + quiet}h${c - start}v1h-${c - start}z`);
        }
      }
      return { dim: matrix.length + quiet * 2, pathData: parts.join(''), err: '' };
    } catch {
      return { dim: 0, pathData: '', err: '请复制链接使用' };
    }
  }, [value]);

  if (!dim || err) {
    return (
      <div
        style={{ width: size, height: 132 }}
        className="cb-panel flex items-center justify-center p-3 text-center text-[12px] text-[#4C6467]"
      >
        {err}
      </div>
    );
  }

  return (
    <div className="inline-flex p-2.5 rounded-xl bg-white border border-[#DCE7E5] shadow-sm shrink-0">
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${dim} ${dim}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label="二维码"
      >
        <rect width={dim} height={dim} fill="#FFFFFF" />
        {pathData && <path d={pathData} fill="#132628" />}
      </svg>
    </div>
  );
};
