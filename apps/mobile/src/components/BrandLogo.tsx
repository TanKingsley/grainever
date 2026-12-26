import React from 'react';
import { Image } from 'react-native';

/** 品牌图标：与 App 桌面图标 / 启动页保持一致的稻穗标记 */
export default function BrandLogo({ size = 30 }: { size?: number }) {
  return (
    <Image
      source={require('../../assets/icon.png')}
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.3),
      }}
      resizeMode="cover"
    />
  );
}
