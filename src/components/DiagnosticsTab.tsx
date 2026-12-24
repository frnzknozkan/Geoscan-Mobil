import React, { useMemo, useState } from 'react';
import { CheckCircle2, XCircle, Play, Download } from 'lucide-react';
import { runGeoScanSelfTests } from '../lib/selfTest';
import { downloadBlob } from '../lib/geo';
import type { TestCaseResult } from '../lib/types';

export const DiagnosticsTab: React.FC = () => {
  const [runCount, setRunCount] = useState(0);

  const results: TestCaseResult[] = useMemo(() => {
    void runCount;
    return runGeoScanSelfTests();
  }, [runCount]);

  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;
  const fixedCount = results.filter((r) => r.bugRef && r.passed).length;

  const exportReport = () => {
    downloadBlob(
      'GeoScan_Hata_Test_Raporu.json',
      'application/json',
      JSON.stringify(
        {
          generated_at: new Date().toISOString(),
          summary: { total: results.length, passed, failed, fixed_regressions: fixedCount },
          results,
        },
        null,
        2
      )
    );
  };

  return (
    <section className="border border-[#23332e] bg-[#111b18] rounded-xl p-5 flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[#e8f0ec]">Otomatik Hata Test Merkezi</h2>
          <p className="text-sm text-[#8ea39a] mt-1 max-w-2xl">
            GeoScan 0.18 kaynak kodunda tespit edilen hataların düzeltildiği ve çekirdek motorların doğrulandığı canlı tarayıcı test paketi.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setRunCount((c) => c + 1)}
            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#a3e670] text-[#0c1a0e] hover:bg-[#b5ed88] transition-colors cursor-pointer whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" /> Testleri Yeniden Çalıştır
          </button>
          <button
            type="button"
            onClick={exportReport}
            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-[#314740] bg-[#0e1614] text-[#e8f0ec] hover:border-[#a3e670] transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" /> Rapor JSON
          </button>
        </div>
      </div>

      {/* Summary Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3">
          <div className="text-xs text-[#8ea39a]">Toplam Test</div>
          <div className="text-2xl font-mono font-semibold text-[#e8f0ec] mt-1">{results.length}</div>
        </div>
        <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3">
          <div className="text-xs text-[#8ea39a]">Başarılı</div>
          <div className="text-2xl font-mono font-semibold text-[#a3e670] mt-1">{passed}</div>
        </div>
        <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3">
          <div className="text-xs text-[#8ea39a]">Başarısız</div>
          <div className={`text-2xl font-mono font-semibold mt-1 ${failed ? 'text-[#fb7185]' : 'text-[#8ea39a]'}`}>{failed}</div>
        </div>
        <div className="border border-[#23332e] bg-[#0e1614] rounded-lg p-3">
          <div className="text-xs text-[#8ea39a]">Düzeltilen 0.18 Hatası</div>
          <div className="text-2xl font-mono font-semibold text-[#38bdf8] mt-1">{fixedCount}</div>
        </div>
      </div>

      {/* Test Results Table */}
      <div className="overflow-x-auto border border-[#23332e] rounded-lg">
        <table className="w-full text-left border-collapse text-sm">
          <thead>
            <tr className="bg-[#0e1614] border-b border-[#23332e] text-xs text-[#8ea39a]">
              <th className="py-2.5 px-3 font-medium">Durum</th>
              <th className="py-2.5 px-3 font-medium">Modül</th>
              <th className="py-2.5 px-3 font-medium">Kontrol / Regresyon</th>
              <th className="py-2.5 px-3 font-medium">Sonuç</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#23332e]">
            {results.map((r) => (
              <tr key={r.id} className="hover:bg-[#16231f]/60 transition-colors">
                <td className="py-2.5 px-3 whitespace-nowrap align-top">
                  {r.passed ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-mono font-medium text-[#a3e670]">
                      <CheckCircle2 className="w-3.5 h-3.5" /> GEÇTİ
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-xs font-mono font-medium text-[#fb7185]">
                      <XCircle className="w-3.5 h-3.5" /> HATA
                    </span>
                  )}
                </td>
                <td className="py-2.5 px-3 text-xs font-mono text-[#8ea39a] whitespace-nowrap align-top">{r.module}</td>
                <td className="py-2.5 px-3 align-top">
                  <div className="text-sm font-medium text-[#e8f0ec]">{r.title}</div>
                  {r.bugRef && <div className="text-xs text-[#f59e0b] mt-0.5">{r.bugRef}</div>}
                </td>
                <td className="py-2.5 px-3 text-xs font-mono text-[#cbd8d2] align-top">{r.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
};
