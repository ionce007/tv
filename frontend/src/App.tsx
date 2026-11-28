// src/App.tsx
import { useState, useEffect, useRef } from 'react';
import KLineChart from './components/KLineChart';
import { themes } from './themes';
import type { ThemeType } from './themes';

const formatSymbol = (input: string): string => {
  const code = input.trim().toLowerCase();
  if (code.startsWith('sh') || code.startsWith('sz') || code.startsWith('bj')) return code;
  if (/^\d{6}$/.test(code)) {
    if (code.startsWith('6')) return `sh${code}`;
    if (code.startsWith('0') || code.startsWith('3')) return `sz${code}`;
    if (code.startsWith('4') || code.startsWith('8') || code.startsWith('9')) return `bj${code}`;
  }
  return code;
};

type SubIndicatorType = 'volume' | 'macd' | 'kdj' | 'cvd' | 'delta' | 'squeeze';

const ALL_SUB_INDICATORS: { id: SubIndicatorType; name: string }[] = [
  { id: 'volume', name: '成交量' },
  { id: 'macd', name: 'MACD' },
  { id: 'kdj', name: 'KDJ' },
  { id: 'cvd', name: 'CVD (累积)' },
  { id: 'delta', name: 'Delta (单日)' },
  { id: 'squeeze', name: 'SQZ (挤压)' },
];

function App() {
  const [symbol, setSymbol] = useState('sh600000');
  const [inputSymbol, setInputSymbol] = useState('600000');
  const [stockName, setStockName] = useState('');
  const [theme, setTheme] = useState<ThemeType>('dark');
  
  const [subIndicators, setSubIndicators] = useState<SubIndicatorType[]>(['volume']);
  const [isVpvrVisible, setIsVpvrVisible] = useState(false);
  
  const [overlays, setOverlays] = useState({
    sma20: true, sma60: false, kama10: false, boll: false, avwap: false,
  });

  const [isOverlaysOpen, setIsOverlaysOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const subDropdownRef = useRef<HTMLDivElement>(null);

  // 点击外部关闭下拉框
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) setIsOverlaysOpen(false);
      if (subDropdownRef.current && !subDropdownRef.current.contains(event.target as Node)) setIsSubOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // 拉取股票名称
  useEffect(() => {
    fetch(`http://127.0.0.1:8081/api/basic_info?symbol=${symbol}`)
      .then(res => res.json())
      .then(res => {
        if (res.code === 200 && res.data) setStockName(res.data.name);
        else setStockName("");
      })
      .catch(() => setStockName(""));
  }, [symbol]);

  const handleLoad = () => {
    setSymbol(formatSymbol(inputSymbol));
    setInputSymbol(formatSymbol(inputSymbol));
  };

  const toggleTheme = () => setTheme(theme === 'dark' ? 'light' : 'dark');
  const toggleOverlay = (key: keyof typeof overlays) => setOverlays(prev => ({ ...prev, [key]: !prev[key] }));
  
  const handleSubIndicatorToggle = (id: SubIndicatorType) => {
    setSubIndicators(prev => {
      if (prev.includes(id)) return prev.filter(x => x !== id);
      if (prev.length >= 4) {
        alert("最多只能同时展示 4 个副图指标！");
        return prev;
      }
      return [...prev, id];
    });
  };

  const [isSubOpen, setIsSubOpen] = useState(false); // 副图下拉状态

  const colors = themes[theme];
  const selectStyle = {
    padding: '4px 8px', background: colors.inputBg, border: `1px solid ${colors.inputBorder}`,
    color: colors.textColor, borderRadius: '4px', fontSize: '13px', cursor: 'pointer', outline: 'none',
  };

  return (
    <div style={{ display: 'flex', height: '100vh', width: '100vw', backgroundColor: colors.background, color: colors.textColor, fontFamily: 'sans-serif' }}>
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        
        {/* 顶部工具栏 */}
        <div style={{ padding: '10px 15px', borderBottom: `1px solid ${colors.headerBorder}`, display: 'flex', alignItems: 'center', gap: '15px', backgroundColor: colors.headerBg, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0, fontSize: '16px', whiteSpace: 'nowrap' }}>📈 量化终端</h2>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div style={{ display: 'flex', gap: '5px' }}>
              <input
                type="text" value={inputSymbol}
                onChange={(e) => setInputSymbol(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleLoad()}
                style={{ padding: '4px 8px', background: colors.inputBg, border: `1px solid ${colors.inputBorder}`, color: colors.textColor, borderRadius: '4px', width: '90px', fontSize: '13px' }}
              />
              <button onClick={handleLoad} style={{ padding: '4px 12px', background: '#2962ff', border: 'none', color: '#fff', borderRadius: '4px', cursor: 'pointer', fontSize: '13px' }}>加载</button>
            </div>
          </div>

          <div style={{ width: '1px', height: '20px', background: colors.headerBorder }} />

          {/* 主图指标下拉多选 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', position: 'relative' }} ref={dropdownRef}>
            <span style={{ fontSize: '13px', opacity: 0.8 }}>主图:</span>
            <div onClick={() => setIsOverlaysOpen(!isOverlaysOpen)} style={{ ...selectStyle, minWidth: '120px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>{Object.entries(overlays).filter(([_, v]) => v).map(([k]) => k.toUpperCase()).join(', ') || '未选择'}</span>
              <span style={{ fontSize: '10px' }}>▼</span>
            </div>
            {isOverlaysOpen && (
              <div style={{ position: 'absolute', top: '100%', left: '40px', marginTop: '5px', background: colors.headerBg, border: `1px solid ${colors.headerBorder}`, borderRadius: '4px', boxShadow: '0 4px 12px rgba(0,0,0,0.3)', padding: '8px', zIndex: 100, display: 'flex', flexDirection: 'column', gap: '8px', minWidth: '120px' }}>
                {Object.keys(overlays).map((key) => (
                  <label key={key} style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '13px' }}>
                    <input type="checkbox" checked={overlays[key as keyof typeof overlays]} onChange={() => toggleOverlay(key as keyof typeof overlays)} />
                    {key.toUpperCase()}
                  </label>
                ))}
              </div>
            )}
          </div>

          {/* VPVR 控制 */}
          <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', fontSize: '13px' }}>
            <input type="checkbox" checked={isVpvrVisible} onChange={(e) => setIsVpvrVisible(e.target.checked)} />
            VPVR
          </label>

          <div style={{ width: '1px', height: '20px', background: colors.headerBorder }} />

          {/* 副图指标下拉多选 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', position: 'relative' }} ref={subDropdownRef}>
            <span style={{ fontSize: '13px', opacity: 0.8 }}>副图:</span>
            <div onClick={() => setIsSubOpen(!isSubOpen)} style={{ ...selectStyle, minWidth: '120px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>{subIndicators.map(id => ALL_SUB_INDICATORS.find(i => i.id === id)?.name.split(' ')[0]).join(', ') || '未选择'}</span>
              <span style={{ fontSize: '10px' }}>▼</span>
            </div>
            {isSubOpen && (
              <div style={{ position: 'absolute', top: '100%', left: '40px', marginTop: '5px', background: colors.headerBg, border: `1px solid ${colors.headerBorder}`, borderRadius: '4px', boxShadow: '0 4px 12px rgba(0,0,0,0.3)', padding: '8px', zIndex: 100, display: 'flex', flexDirection: 'column', gap: '8px', minWidth: '120px' }}>
                {ALL_SUB_INDICATORS.map(ind => (
                  <label key={ind.id} style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '13px', color: subIndicators.includes(ind.id) ? '#2962ff' : colors.textColor }}>
                    <input type="checkbox" checked={subIndicators.includes(ind.id)} onChange={() => handleSubIndicatorToggle(ind.id)} />
                    {ind.name}
                  </label>
                ))}
              </div>
            )}
          </div>

          <button onClick={toggleTheme} style={{ marginLeft: 'auto', padding: '4px 12px', background: theme === 'dark' ? '#363a45' : '#e0e0e0', border: 'none', color: colors.textColor, borderRadius: '4px', cursor: 'pointer', fontSize: '13px' }}>
            {theme === 'dark' ? '☀️ 浅色' : '🌙 深色'}
          </button>
        </div>

        <div style={{ flex: 1, position: 'relative' }}>
          <KLineChart 
            symbol={symbol} 
            theme={theme} 
            subIndicators={subIndicators} 
            overlays={overlays} 
            isVpvrVisible={isVpvrVisible} 
            stockName={stockName} // <--- 传入股票名称
          />
        </div>
      </div>
    </div>
  );
}

export default App;