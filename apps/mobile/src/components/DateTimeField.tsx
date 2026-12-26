import React, { useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import DateTimePicker, {
  type DateTimePickerEvent,
} from '@react-native-community/datetimepicker';
import Feather from '@expo/vector-icons/Feather';
import { dayPad2, localDayStr } from '../format';
import { T } from '../theme';
import { s } from '../styles';

export interface DateTimeFieldProps {
  mode: 'date' | 'time';
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
}

function parseValue(mode: 'date' | 'time', value: string) {
  if (mode === 'date') {
    const [y, m, d] = value.split('-').map(Number);
    if (y && m && d) return new Date(y, m - 1, d);
    return new Date();
  }
  const [h, mi] = value.split(':').map(Number);
  const d = new Date();
  if (!Number.isNaN(h) && !Number.isNaN(mi)) d.setHours(h, mi, 0, 0);
  return d;
}

function formatValue(mode: 'date' | 'time', d: Date) {
  return mode === 'date'
    ? localDayStr(d)
    : `${dayPad2(d.getHours())}:${dayPad2(d.getMinutes())}`;
}

export default function DateTimeField({
  mode,
  value,
  onChange,
  disabled,
  placeholder,
}: DateTimeFieldProps) {
  const [show, setShow] = useState(false);
  const [temp, setTemp] = useState(() => parseValue(mode, value));

  const open = () => {
    if (disabled) return;
    setTemp(parseValue(mode, value));
    setShow(true);
  };

  const handleChange = (event: DateTimePickerEvent, date?: Date) => {
    if (Platform.OS === 'android') {
      setShow(false);
      if (event.type === 'set' && date) onChange(formatValue(mode, date));
      return;
    }
    if (date) setTemp(date);
  };

  const confirmIos = () => {
    onChange(formatValue(mode, temp));
    setShow(false);
  };

  return (
    <>
      <Pressable
        style={[s.dateTimeField, disabled && { opacity: 0.5 }]}
        onPress={open}
        disabled={disabled}
      >
        <Feather
          name={mode === 'date' ? 'calendar' : 'clock'}
          size={14}
          color={T.ink3}
        />
        <Text style={[s.dateTimeFieldText, !value && { color: T.ink3 }]}>
          {value || placeholder || (mode === 'date' ? '选择日期' : '选择时间')}
        </Text>
      </Pressable>
      {show && Platform.OS === 'android' ? (
        <DateTimePicker
          value={temp}
          mode={mode}
          display="default"
          onChange={handleChange}
          is24Hour
        />
      ) : null}
      {show && Platform.OS === 'ios' ? (
        <Modal transparent animationType="fade" onRequestClose={() => setShow(false)}>
          <Pressable style={s.sheetBackdrop} onPress={() => setShow(false)}>
            <Pressable style={s.datePickerCard} onPress={() => undefined}>
              <DateTimePicker
                value={temp}
                mode={mode}
                display="spinner"
                themeVariant={T.mode}
                onChange={handleChange}
                locale="zh-CN"
                is24Hour
              />
              <View style={s.detailActions}>
                <TouchableOpacity
                  style={s.ghostBtn}
                  onPress={() => setShow(false)}
                >
                  <Text style={s.ghostBtnText}>取消</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.primaryBtn} onPress={confirmIos}>
                  <Text style={s.primaryBtnText}>确定</Text>
                </TouchableOpacity>
              </View>
            </Pressable>
          </Pressable>
        </Modal>
      ) : null}
    </>
  );
}
