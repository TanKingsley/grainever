import React, { useMemo, useRef } from 'react';
import { Animated, PanResponder, Text, TouchableOpacity, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { s } from '../styles';
import { warningHaptic } from '../haptics';

export default function SwipeRow({
  children,
  onDelete,
  disabled,
  flat,
}: {
  children: React.ReactNode;
  onDelete: () => void;
  disabled?: boolean;
  flat?: boolean;
}) {
  const translateX = useRef(new Animated.Value(0)).current;
  const openRef = useRef(false);

  const close = () => {
    openRef.current = false;
    Animated.spring(translateX, {
      toValue: 0,
      useNativeDriver: true,
      bounciness: 3,
      speed: 18,
    }).start();
  };

  const open = () => {
    openRef.current = true;
    Animated.spring(translateX, {
      toValue: -84,
      useNativeDriver: true,
      bounciness: 3,
      speed: 18,
    }).start();
  };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) =>
          !disabled && Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.4,
        onPanResponderMove: (_, g) => {
          const base = openRef.current ? -84 : 0;
          translateX.setValue(Math.max(-96, Math.min(0, base + g.dx)));
        },
        onPanResponderRelease: (_, g) => {
          const base = openRef.current ? -84 : 0;
          if (base + g.dx < -48) open();
          else close();
        },
        onPanResponderTerminate: () => close(),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [disabled, translateX],
  );

  return (
    <View style={[s.swipeWrap, flat && s.swipeWrapFlat]}>
      <View style={s.swipeActions}>
        <TouchableOpacity
          style={s.swipeDeleteBtn}
          disabled={disabled}
          onPress={() => {
            warningHaptic();
            close();
            onDelete();
          }}
        >
          <Feather name="trash-2" size={16} color="#fff" />
          <Text style={s.swipeDeleteText}>删除</Text>
        </TouchableOpacity>
      </View>
      <Animated.View style={{ transform: [{ translateX }] }} {...pan.panHandlers}>
        {children}
      </Animated.View>
    </View>
  );
}
