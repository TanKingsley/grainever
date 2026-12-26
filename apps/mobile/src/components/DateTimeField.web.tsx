import React from 'react';
import { TextInput, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { T } from '../theme';
import { s } from '../styles';
import type { DateTimeFieldProps } from './DateTimeField';

export default function DateTimeField({
  mode,
  value,
  onChange,
  disabled,
  placeholder,
}: DateTimeFieldProps) {
  return (
    <View style={[s.dateTimeField, disabled && { opacity: 0.5 }]}>
      <Feather
        name={mode === 'date' ? 'calendar' : 'clock'}
        size={14}
        color={T.ink3}
      />
      <TextInput
        style={s.dateTimeFieldInput}
        value={value}
        onChangeText={onChange}
        placeholder={
          placeholder || (mode === 'date' ? 'YYYY-MM-DD' : 'HH:mm')
        }
        placeholderTextColor={T.ink3}
        editable={!disabled}
      />
    </View>
  );
}
