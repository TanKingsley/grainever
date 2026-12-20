import { useEffect } from 'react';
import MainLibrary from './windows/MainLibrary';
import Pet from './windows/Pet';

/** 同一个 Vite 入口承载两类窗口：主窗口（沉淀库）与桌面宠物窗口（?window=pet） */
export default function App() {
  const isPet = new URLSearchParams(window.location.search).get('window') === 'pet';

  useEffect(() => {
    document.body.dataset.window = isPet ? 'pet' : 'main';
  }, [isPet]);

  return isPet ? <Pet /> : <MainLibrary />;
}
