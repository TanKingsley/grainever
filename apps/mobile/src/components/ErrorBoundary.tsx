import React from 'react';
import { SafeAreaView, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { s } from '../styles';
import { T } from '../theme';

interface Props {
  children: React.ReactNode;
}

interface State {
  error: Error | null;
}

export default class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[GrainEver] UI error:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <SafeAreaView style={s.root}>
        <ScrollView contentContainerStyle={s.errorBoundaryWrap}>
          <View style={s.errorBoundaryIcon}>
            <Feather name="alert-triangle" size={24} color={T.danger} />
          </View>
          <Text style={s.errorBoundaryTitle}>页面出现了一点问题</Text>
          <Text style={s.errorBoundaryHint}>
            你的内容已经保存在服务器，不会丢失。可以点击下方重试；如果仍然失败，请完全关闭并重新打开应用。
          </Text>
          <View style={s.errorBoundaryBox}>
            <Text style={s.errorBoundaryMsg} selectable>
              {this.state.error.message || String(this.state.error)}
            </Text>
          </View>
          <TouchableOpacity
            style={s.errorBoundaryBtn}
            activeOpacity={0.85}
            onPress={() => this.setState({ error: null })}
          >
            <Text style={s.errorBoundaryBtnText}>重试</Text>
          </TouchableOpacity>
        </ScrollView>
      </SafeAreaView>
    );
  }
}
