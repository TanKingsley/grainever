import React from 'react';
import { Linking, Text, TouchableOpacity, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { s } from '../styles';
import { T } from '../theme';

interface LinkMeta {
  url?: string;
  domain?: string;
  title?: string;
}

export default function LinkAttachment({ meta }: { meta?: Record<string, unknown> }) {
  const raw = meta?.link;
  const single = raw && typeof raw === 'object' ? (raw as LinkMeta) : ({} as LinkMeta);
  const list: LinkMeta[] = [];
  if (Array.isArray(meta?.links)) {
    for (const item of meta.links) {
      if (item && typeof item === 'object') {
        const l = item as LinkMeta;
        if (typeof l.url === 'string' && l.url) list.push(l);
      }
    }
  }
  const fallbackUrl =
    typeof single.url === 'string' && single.url
      ? single.url
      : typeof meta?.url === 'string'
        ? (meta.url as string)
        : '';
  if (!list.length && fallbackUrl) {
    list.push({
      url: fallbackUrl,
      domain: single.domain,
      title: single.title || (typeof meta?.title === 'string' ? (meta.title as string) : undefined),
    });
  }
  if (!list.length) return null;
  return (
    <View style={{ gap: 8 }}>
      {list.map((link, idx) => {
        const url = link.url || '';
        const domain =
          (typeof link.domain === 'string' && link.domain) ||
          url.replace(/^https?:\/\//i, '').split('/')[0];
        const title = (typeof link.title === 'string' && link.title) || domain || url;
        return (
          <TouchableOpacity
            key={`${url}-${idx}`}
            style={s.linkCard}
            activeOpacity={0.82}
            onPress={() => {
              void Linking.openURL(url).catch(() => undefined);
            }}
          >
            <View style={s.linkCardIcon}>
              <Feather name="link" size={17} color={T.pine} />
            </View>
            <View style={s.linkCardMain}>
              <Text style={s.linkCardTitle} numberOfLines={1}>
                {title}
              </Text>
              <Text style={s.linkCardUrl} numberOfLines={1}>
                {domain} · {url}
              </Text>
            </View>
            <Feather name="external-link" size={15} color={T.ink3} />
          </TouchableOpacity>
        );
      })}
    </View>
  );
}
