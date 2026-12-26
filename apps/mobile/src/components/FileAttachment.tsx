import React from 'react';
import { Linking, Text, TouchableOpacity, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { fileUrl } from '../api';
import { fmtFileSize } from '../format';
import { s } from '../styles';
import { T } from '../theme';

export default function FileAttachment({
  meta,
}: {
  meta?: Record<string, unknown>;
}) {
  const url = typeof meta?.file === 'string' ? meta.file : '';
  if (!url) return null;
  const name = typeof meta?.name === 'string' ? meta.name : '文件';
  const mime = typeof meta?.mime === 'string' ? meta.mime : '';
  const size = typeof meta?.size === 'number' ? meta.size : 0;
  const ext =
    (name.includes('.') ? name.split('.').pop() : '') ||
    mime.split('/').pop() ||
    '文件';
  const open = () => {
    void Linking.openURL(fileUrl(url)).catch(() => undefined);
  };
  return (
    <TouchableOpacity style={s.fileCard} activeOpacity={0.8} onPress={open}>
      <View style={s.fileCardIcon}>
        <Feather name="file-text" size={19} color={T.pine} />
      </View>
      <View style={s.fileCardMain}>
        <Text style={s.fileCardName} numberOfLines={1}>
          {name}
        </Text>
        <Text style={s.fileCardMeta}>
          {ext.toUpperCase()}
          {size ? ` · ${fmtFileSize(size)}` : ''} · 点击打开 / 下载
        </Text>
      </View>
      <Feather name="download" size={16} color={T.ink3} />
    </TouchableOpacity>
  );
}
