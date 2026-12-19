window.__ModuleLoader__.load({
  id: 'dsh-memory-bank',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives');
    const { SettingsForm, SettingsValueField, SettingsFormModel, settingsNumberField } = primitives;

    const en = {
      title: 'Memory',
      description: 'Configure persistent memory budgets and nudge frequency.',
      memoryLimit: 'Memory budget (chars)',
      memoryLimitHint: 'Character budget for MEMORY.md (the agent’s own notes).',
      userLimit: 'User profile budget (chars)',
      userLimitHint: 'Character budget for USER.md (what the agent knows about you).',
      memoryNudge: 'Memory nudge interval (steps)',
      memoryNudgeHint: 'Remind the agent to save memory every N steps; 0 disables it.',
      backupKeep: 'Memory backup copies',
      backupKeepHint: 'How many previous memory versions to keep as .bak snapshots.',
      recentSessionMessages: 'Recent session recap messages',
      recentSessionMessagesHint: 'How many messages from the most recent previous session to inject as continuity context.',
      recentSessionChars: 'Recent session recap budget (chars)',
      recentSessionCharsHint: 'Character budget for the previous-session recap.',
      overridden: 'Overridden',
      reset: 'Reset to default',
      readOnly: 'This deployment stores settings read-only.',
      unavailable: 'This plugin is not loaded, so it cannot be configured right now.',
      save: 'Save',
      saving: 'Saving…',
      saveFailed: 'The deployment did not accept these values; they were left for you to correct.',
      invalidNumber: 'Enter a number, or leave blank to use the default.'
    };

    const zh = {
      title: '记忆设置',
      description: '配置持久记忆的容量预算与提醒频率。',
      memoryLimit: '记忆上限（字符）',
      memoryLimitHint: 'MEMORY.md（agent 自己的笔记）的字符预算。',
      userLimit: '用户画像上限（字符）',
      userLimitHint: 'USER.md（agent 对你的了解）的字符预算。',
      memoryNudge: '记忆提醒间隔（步）',
      memoryNudgeHint: '每多少步提醒 agent 保存记忆；0 表示关闭。',
      backupKeep: '记忆备份保留份数',
      backupKeepHint: '每次写入前保留多少份历史版本（.bak 快照）。',
      recentSessionMessages: '上次会话回顾条数',
      recentSessionMessagesHint: '新会话开始时注入最近一次会话的最后几条消息，用于跨会话连续。',
      recentSessionChars: '上次会话回顾字符上限',
      recentSessionCharsHint: '回顾内容的字符预算。',
      overridden: '已覆盖',
      reset: '恢复默认',
      readOnly: '本部署的设置为只读。',
      unavailable: '该插件当前未加载，暂时无法配置。',
      save: '保存',
      saving: '保存中…',
      saveFailed: '本部署没有接受这些数值，已保留供你修改。',
      invalidNumber: '请填数字；留空表示使用默认值。'
    };

    function formLabels(t) {
      return {
        unavailable: t('unavailable'),
        readOnly: t('readOnly'),
        saveFailed: t('saveFailed'),
        save: t('save'),
        saving: t('saving')
      };
    }

    const FIELDS = [
      ['memoryCharLimit', 'memoryLimit', 'memoryLimitHint', 'memory-limit'],
      ['userCharLimit', 'userLimit', 'userLimitHint', 'user-limit'],
      ['memoryNudgeInterval', 'memoryNudge', 'memoryNudgeHint', 'memory-nudge'],
      ['backupKeep', 'backupKeep', 'backupKeepHint', 'memory-backups'],
      ['recentSessionMessages', 'recentSessionMessages', 'recentSessionMessagesHint', 'recent-session-messages'],
      ['recentSessionChars', 'recentSessionChars', 'recentSessionCharsHint', 'recent-session-chars']
    ];

    function MemoryCard(props) {
      const t = props.t;
      const state = props.useMemoryCard((snapshot) => snapshot);
      if (props.view === 'summary') return t('description');
      return h(SettingsForm, {
        labels: formLabels(t),
        state,
        onSave: props.save,
        onDiscard: props.discard
      }, FIELDS.map(([field, label, hint, id]) =>
        h(SettingsValueField, {
          key: field,
          id,
          label: t(label),
          hint: t(hint),
          overriddenLabel: t('overridden'),
          resetLabel: t('reset'),
          invalidLabel: t('invalidNumber'),
          numeric: true,
          disabled: !state.writable,
          ...state[field],
          onEdit: (text) => props.edit(field, text),
          onReset: () => props.resetField(field)
        })
      ));
    }

    const styles = {
      input: {
        width: '100%', boxSizing: 'border-box', borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35))',
        background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.08))',
        color: 'inherit', padding: '8px 10px', font: 'inherit', outline: 'none'
      },
      button: {
        padding: '6px 12px', borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35))',
        background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.08))',
        color: 'inherit', cursor: 'pointer', font: 'inherit', fontSize: 13
      },
      primary: {
        padding: '6px 14px', borderRadius: 8,
        border: '1px solid var(--dsw-alias-button-ghost-active-border, rgba(128,128,128,.5))',
        background: 'var(--dsw-alias-button-ghost-active-fill, rgba(128,128,128,.2))',
        color: 'inherit', cursor: 'pointer', font: 'inherit', fontSize: 13, fontWeight: 600
      },
      activeTab: {
        padding: '6px 12px', borderRadius: 8,
        border: '1px solid var(--dsw-alias-button-ghost-active-border, rgba(128,128,128,.5))',
        background: 'var(--dsw-alias-button-ghost-active-fill, rgba(128,128,128,.2))',
        color: 'inherit', cursor: 'pointer', font: 'inherit', fontSize: 13
      },
      card: {
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.3))',
        borderRadius: 12,
        background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,.05))',
        padding: 14
      },
      chip: {
        fontSize: 12, padding: '2px 9px', borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35))',
        background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.08))'
      },
      toolbar: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
      label: { fontSize: 12, opacity: 0.65 },
      body: { marginTop: 8, whiteSpace: 'pre-wrap', lineHeight: 1.65, fontSize: 14, opacity: 0.95 }
    };
    const splitList = (value) => String(value ?? '').split(/[,，、]/).map((item) => item.trim()).filter(Boolean);

    function MemoryVaultSection() {
      const [data, setData] = React.useState({ presets: [], preset: '', enabled: true, resident: '', notice: '', entries: [], tags: [], issues: null, exportText: '', importText: '', selectedTag: '', tagRename: '', loading: true, error: '' });
      const [view, setView] = React.useState('entries');
      const [draft, setDraft] = React.useState(null);
      const [tagName, setTagName] = React.useState('');
      const [diaryDate, setDiaryDate] = React.useState('');
      const [diaryDays, setDiaryDays] = React.useState([]);
      const [busy, setBusy] = React.useState(false);
      const [sourceView, setSourceView] = React.useState(null);
      const [diaryDraft, setDiaryDraft] = React.useState('');

      const applyValue = (value, keepDraft) => {
        setData((prev) => ({
          presets: value.presets || prev.presets,
          preset: value.preset || prev.preset,
          enabled: value.enabled ?? prev.enabled,
          resident: value.resident ?? prev.resident,
          notice: prev.notice,
          issues: prev.issues,
          exportText: prev.exportText,
          importText: prev.importText,
          selectedTag: prev.selectedTag,
          tagRename: prev.tagRename,
          entries: keepDraft ? prev.entries : (value.entries || prev.entries),
          tags: value.tags || prev.tags,
          loading: false,
          error: value.error || ''
        }));
      };

      const load = (preset) => {
        const query = preset ? `?preset=${encodeURIComponent(preset)}` : '';
        fetch(`/api/dsh-memory-bank/vault${query}`)
          .then((res) => res.json())
          .then((value) => applyValue(value, false))
          .catch((err) => setData((prev) => ({ ...prev, loading: false, error: String(err) })));
      };

      React.useEffect(() => { load(); }, []);

      // Poll while the panel is open so entries written by the agent show up.
      React.useEffect(() => {
        const timer = setInterval(() => {
          if (draft) return;
          const query = data.preset ? `?preset=${encodeURIComponent(data.preset)}` : '';
          fetch(`/api/dsh-memory-bank/vault${query}`)
            .then((res) => res.json())
            .then((value) => applyValue(value, true))
            .catch(() => {});
        }, 5000);
        return () => clearInterval(timer);
      }, [data.preset, draft]);

      React.useEffect(() => {
        if (view !== 'diary' || !data.preset) return;
        const params = new URLSearchParams({ preset: data.preset, diary: diaryDate });
        fetch(`/api/dsh-memory-bank/vault?${params}`)
          .then((res) => res.json())
          .then((value) => {
            setDiaryDays(value.days || []);
            setDiaryDate(value.date || '');
            setDiaryDraft(value.content || '');
          })
          .catch(() => setDiaryDraft(''));
      }, [view, diaryDate, data.preset]);

      const post = (body) => {
        setBusy(true);
        fetch('/api/dsh-memory-bank/vault', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...body, preset: data.preset })
        })
          .then((res) => res.json())
          .then((value) => applyValue(value, false))
          .catch((err) => setData((prev) => ({ ...prev, error: String(err) })))
          .finally(() => setBusy(false));
      };

      const loadSource = (entry) => {
        if (!entry.source) return;
        if (sourceView && sourceView.title === entry.title) {
          setSourceView(null);
          return;
        }
        const params = new URLSearchParams({ preset: data.preset, source: entry.source });
        fetch(`/api/dsh-memory-bank/vault?${params}`)
          .then((res) => res.json())
          .then((value) => setSourceView({ title: entry.title, messages: value.messages || [], error: value.error || '' }))
          .catch((err) => setSourceView({ title: entry.title, messages: [], error: String(err) }));
      };

      const vaultPost = (body) => fetch('/api/dsh-memory-bank/vault', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, preset: data.preset })
      }).then((res) => res.json());

      const runCheckup = () => {
        vaultPost({ action: 'checkup' })
          .then((value) => setData((prev) => ({ ...prev, issues: value.issues || [], error: value.error || '' })))
          .catch((err) => setData((prev) => ({ ...prev, error: String(err) })));
      };

      const runExport = () => {
        vaultPost({ action: 'export' })
          .then((value) => setData((prev) => ({ ...prev, exportText: value.data || '', importText: '', error: value.error || '' })))
          .catch((err) => setData((prev) => ({ ...prev, error: String(err) })));
      };

      const runImport = () => {
        vaultPost({ action: 'import', data: data.importText })
          .then((value) => {
            if (value.error) setData((prev) => ({ ...prev, error: value.error }));
            else setData((prev) => ({
              ...prev,
              entries: value.entries || prev.entries,
              tags: value.tags || prev.tags,
              importText: '',
              notice: value.message || '导入完成'
            }));
          })
          .catch((err) => setData((prev) => ({ ...prev, error: String(err) })));
      };

      const renameTag = () => {
        if (!data.selectedTag || !data.tagRename.trim()) return;
        vaultPost({ action: 'tag-rename', name: data.selectedTag, new_name: data.tagRename.trim() })
          .then((value) => {
            if (value.error) setData((prev) => ({ ...prev, error: value.error }));
            else setData((prev) => ({
              ...prev,
              entries: value.entries || prev.entries,
              tags: value.tags || prev.tags,
              selectedTag: '',
              tagRename: '',
              notice: '标签已重命名'
            }));
          })
          .catch((err) => setData((prev) => ({ ...prev, error: String(err) })));
      };

      const deleteTag = () => {
        if (!data.selectedTag) return;
        vaultPost({ action: 'tag-delete', name: data.selectedTag })
          .then((value) => {
            if (value.error) setData((prev) => ({ ...prev, error: value.error }));
            else setData((prev) => ({
              ...prev,
              entries: value.entries || prev.entries,
              tags: value.tags || prev.tags,
              selectedTag: '',
              notice: '标签已删除'
            }));
          })
          .catch((err) => setData((prev) => ({ ...prev, error: String(err) })));
      };

      const field = (label, key, textarea) => h('label', { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
        h('span', { style: styles.label }, label),
        textarea
          ? h('textarea', {
            value: draft[key] ?? '',
            rows: key === 'body' ? 8 : 2,
            onChange: (e) => setDraft({ ...draft, [key]: e.target.value }),
            style: { ...styles.input, resize: 'vertical', lineHeight: 1.6 }
          })
          : h('input', {
            value: draft[key] ?? '',
            onChange: (e) => setDraft({ ...draft, [key]: e.target.value }),
            style: styles.input
          }));

      const renderDraft = () => h('div', {
        style: { display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.25))' }
      },
        field('标题', 'title'),
        field('正文', 'body', true),
        field('标签（逗号分隔）', 'tagsText'),
        field('关键词（逗号分隔）', 'keywordsText'),
        h('div', { style: { display: 'flex', gap: 8 } },
          h('button', {
            style: styles.primary,
            disabled: busy,
            onClick: () => post({
              action: 'save',
              entry: {
                title: draft.title,
                body: draft.body,
                tags: splitList(draft.tagsText),
                keywords: splitList(draft.keywordsText),
                created: draft.created,
                source: draft.source
              }
            })
          }, '保存'),
          h('button', { style: styles.button, disabled: busy, onClick: () => setDraft(null) }, '取消'),
          draft.created
            ? h('button', { style: { ...styles.button, color: '#e06c75' }, disabled: busy, onClick: () => { post({ action: 'delete', title: draft.title }); setDraft(null); } }, '删除')
            : null
        )
      );

      const renderEntries = () => h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        data.entries.length === 0
          ? h('div', { style: { opacity: 0.55, padding: '12px 2px' } }, '还没有记忆条目。')
          : data.entries.map((entry) => {
            const open = draft && draft.created === entry.created && draft.title === entry.title;
            return h('div', { key: `${entry.title}-${entry.created}`, style: styles.card },
              h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
                h('strong', { style: { flex: '1 1 auto', fontSize: 15 } }, entry.title),
                (data.resident || '').includes(entry.title)
                  ? h('span', { style: { ...styles.chip, fontSize: 11, opacity: 0.8 } }, '已置顶')
                  : null,
                (entry.tags || []).map((tag) => h('span', { key: tag, style: styles.chip }, `#${tag}`))
              ),
              h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, fontSize: 12, opacity: 0.55 } },
                h('span', null, String(entry.created || '').slice(0, 10)),
                h('button', {
                  style: { ...styles.button, padding: '2px 8px', fontSize: 12 },
                  onClick: () => setDraft({ ...entry, tagsText: (entry.tags || []).join(', '), keywordsText: (entry.keywords || []).join(', ') })
                }, '编辑'),
                (data.resident || '').includes(entry.title)
                  ? h('button', {
                    style: { ...styles.button, padding: '2px 8px', fontSize: 12 },
                    onClick: () => {
                      post({ action: 'unpin', title: entry.title });
                      setData((prev) => ({ ...prev, notice: `已取消置顶：${entry.title}` }));
                      setTimeout(() => setData((prev) => ({ ...prev, notice: '' })), 2500);
                    }
                  }, '取消置顶')
                  : h('button', {
                    style: { ...styles.button, padding: '2px 8px', fontSize: 12 },
                    onClick: () => {
                      post({ action: 'pin', title: entry.title });
                      setData((prev) => ({ ...prev, notice: `已置顶：${entry.title}` }));
                      setTimeout(() => setData((prev) => ({ ...prev, notice: '' })), 2500);
                    }
                  }, '置顶'),
                entry.source
                  ? h('button', {
                    style: { ...styles.button, padding: '2px 8px', fontSize: 12 },
                    onClick: () => loadSource(entry)
                  }, sourceView && sourceView.title === entry.title ? '收起原文' : '看原文')
                  : null
              ),
              open ? renderDraft() : h('div', { style: styles.body }, entry.body),
              sourceView && sourceView.title === entry.title
                ? h('div', {
                  style: { marginTop: 10, paddingTop: 10, borderTop: '1px solid rgba(128,128,128,.2)', display: 'flex', flexDirection: 'column', gap: 6 }
                },
                  sourceView.messages.length === 0 && !sourceView.error
                    ? h('div', { style: styles.label }, '没有找到原文消息。')
                    : null,
                  sourceView.messages.map((message, index) => h('div', {
                    key: index,
                    style: { fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap' }
                  },
                    h('strong', { style: { opacity: 0.7 } }, `${message.role}：`),
                    message.text
                  )),
                  sourceView.error ? h('div', { style: { color: '#e06c75', fontSize: 13 } }, sourceView.error) : null
                )
                : null
            );
          })
      );

      const renderDiary = () => h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h('div', { style: styles.toolbar },
          h('select', {
            value: diaryDate,
            onChange: (e) => setDiaryDate(e.target.value),
            style: { ...styles.input, width: 170, padding: '6px 10px' }
          }, diaryDays.length === 0
            ? h('option', { value: '' }, '（还没有日记）')
            : diaryDays.map((day) => h('option', { key: day, value: day }, day))),
          h('button', {
            style: styles.primary,
            onClick: () => {
              if (!diaryDate) return;
              post({ action: 'diary-save', date: diaryDate, content: diaryDraft });
              setData((prev) => ({ ...prev, notice: `日记已保存：${diaryDate}` }));
              setTimeout(() => setData((prev) => ({ ...prev, notice: '' })), 2500);
            }
          }, '保存日记'),
          h('button', {
            style: styles.button,
            onClick: () => {
              const today = new Date().toISOString().slice(0, 10);
              setDiaryDate(today);
              setDiaryDraft('');
            }
          }, '写今天')
        ),
        h('textarea', {
          value: diaryDraft,
          rows: 18,
          onChange: (e) => setDiaryDraft(e.target.value),
          placeholder: '选择日期或点「写今天」开始。',
          style: { ...styles.input, resize: 'vertical', lineHeight: 1.7, minHeight: 160 }
        })
      );

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
        h('div', { style: styles.toolbar },
          h('select', {
            value: data.preset,
            onChange: (e) => { setDraft(null); load(e.target.value); },
            style: { ...styles.input, width: 170, padding: '6px 10px' }
          }, data.presets.map((preset) => h('option', { key: preset, value: preset }, preset))),
          h('label', { style: { ...styles.chip, display: 'inline-flex', gap: 6, alignItems: 'center', cursor: 'pointer' } },
            h('input', { type: 'checkbox', checked: data.enabled !== false, onChange: (e) => post({ action: 'toggle', enabled: e.target.checked }) }),
            '记忆注入'
          ),
          h('button', { style: view === 'entries' ? styles.activeTab : styles.button, onClick: () => setView('entries') }, '条目'),
          h('button', { style: view === 'diary' ? styles.activeTab : styles.button, onClick: () => setView('diary') }, '日记'),
          h('button', {
            style: styles.button,
            onClick: () => setDraft({ title: '', body: '', tagsText: '', keywordsText: '', created: '', source: '' })
          }, '新建条目'),
          h('button', { style: styles.button, onClick: runCheckup }, '健康检查'),
          h('button', { style: styles.button, onClick: runExport }, '导出'),
          h('button', {
            style: styles.button,
            onClick: () => setData((prev) => ({ ...prev, importText: prev.importText || ' ', exportText: '' }))
          }, '导入')
        ),
        h('div', { style: { ...styles.toolbar, gap: 6 } },
          h('span', { style: styles.label }, '标签池'),
          data.tags.map((tag) => {
            const selected = data.selectedTag === tag.name;
            return h('span', {
              key: tag.name,
              style: { ...styles.chip, cursor: 'pointer', ...(selected ? styles.activeTab : {}) },
              onClick: () => setData((prev) => ({
                ...prev,
                selectedTag: prev.selectedTag === tag.name ? '' : tag.name,
                tagRename: tag.name
              }))
            }, tag.name);
          }),
          h('input', {
            value: tagName,
            placeholder: '新标签',
            onChange: (e) => setTagName(e.target.value),
            style: { ...styles.input, width: 110, padding: '5px 9px' }
          }),
          h('button', {
            style: styles.button,
            onClick: () => { if (tagName.trim()) { post({ action: 'tag', name: tagName.trim() }); setTagName(''); } }
          }, '添加')
        ),
        data.selectedTag
          ? h('div', { style: { ...styles.toolbar, gap: 6 } },
            h('span', { style: styles.label }, `管理标签「${data.selectedTag}」`),
            h('input', {
              value: data.tagRename,
              onChange: (e) => setData((prev) => ({ ...prev, tagRename: e.target.value })),
              style: { ...styles.input, width: 140, padding: '5px 9px' }
            }),
            h('button', { style: styles.button, onClick: renameTag }, '重命名'),
            h('button', { style: { ...styles.button, color: '#e06c75' }, onClick: deleteTag }, '删除'),
            h('button', {
              style: styles.button,
              onClick: () => setData((prev) => ({ ...prev, selectedTag: '' }))
            }, '取消')
          )
          : null,
        h('div', { style: styles.card },
          h('div', { style: { ...styles.label, marginBottom: 6 } }, '常驻记忆（每次请求注入）'),
          h('div', { style: { whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.6, opacity: 0.9 } },
            data.resident || '（空——把重要条目「置顶」到这里）')
        ),
        data.issues
          ? h('div', { style: styles.card },
            h('div', { style: { ...styles.label, marginBottom: 6 } }, `健康检查（${data.issues.length} 项）`),
            data.issues.length === 0
              ? h('div', { style: { fontSize: 13, opacity: 0.8 } }, '没有发现问题。')
              : h('ul', { style: { margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7 } },
                data.issues.map((issue, index) => h('li', { key: index }, issue.detail)))
          )
          : null,
        data.exportText
          ? h('div', { style: styles.card },
            h('div', { style: { ...styles.label, marginBottom: 6 } }, '导出（可复制）'),
            h('textarea', {
              value: data.exportText,
              readOnly: true,
              rows: 10,
              style: { ...styles.input, resize: 'vertical', fontFamily: 'monospace', fontSize: 12 }
            })
          )
          : null,
        data.importText !== ''
          ? h('div', { style: styles.card },
            h('div', { style: { ...styles.label, marginBottom: 6 } }, '导入（粘贴 JSON）'),
            h('textarea', {
              value: data.importText,
              rows: 8,
              onChange: (e) => setData((prev) => ({ ...prev, importText: e.target.value })),
              style: { ...styles.input, resize: 'vertical', fontFamily: 'monospace', fontSize: 12 }
            }),
            h('div', { style: { ...styles.toolbar, marginTop: 8 } },
              h('button', { style: styles.primary, onClick: runImport }, '导入'),
              h('button', {
                style: styles.button,
                onClick: () => setData((prev) => ({ ...prev, importText: '' }))
              }, '取消')
            )
          )
          : null,
        data.notice ? h('div', { style: { fontSize: 13, opacity: 0.85 } }, data.notice) : null,
        data.error ? h('div', { style: { color: '#e06c75', fontSize: 13 } }, data.error) : null,
        draft && !draft.created ? h('div', { style: styles.card }, renderDraft()) : null,
        view === 'entries' ? renderEntries() : renderDiary()
      );
    }

    // ------------------------------------------------------------------
    // 记忆库主页面（侧边栏入口）
    // ------------------------------------------------------------------
    function MemoryVaultPage() {
      return h('div', { style: { height: '100%', overflowY: 'auto', padding: '28px 32px 56px' } },
        h('div', { style: { maxWidth: 960, margin: '0 auto' } },
          h(MemoryVaultSection)
        )
      );
    }

    function MemoryVaultIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true
      }, h('path', {
        d: 'M6.75 3.5A2.75 2.75 0 0 1 9.5.75h5A2.75 2.75 0 0 1 17.25 3.5v17.25a.75.75 0 0 1-1.17.62L12 18.02l-4.08 3.35a.75.75 0 0 1-1.17-.62V3.5Z',
        fill: 'currentColor'
      }));
    }

    const NS = 'memory';
    const INJECT = ['slots', 'locale', 'configForms'];

    class MemoryCardController {
      constructor(scope) {
        this.form = new SettingsFormModel(scope, FIELDS.map(([field]) => settingsNumberField(field)));
        this.store = this.form.bind(() => this.projection());
      }

      projection() {
        const out = { ...this.form.shell() };
        for (const [field] of FIELDS) out[field] = this.form.field(field);
        return out;
      }

      inject() {
        return { hooks: { memoryCard: this.store }, ...this.form.actions() };
      }

      dispose() {
        this.form.dispose();
      }
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register('settings.memory', { zh, en }), 'ui-memory: dictionaries');
      const t = ctx.locale.bind('settings.memory');
      const card = new MemoryCardController(ctx.configForms.get(NS));
      ctx.effect(() => () => card.dispose(), 'ui-memory: form subscription');
      ctx.effect(() => ctx.configForms.whileServed([NS], () => ctx.slots.inject('plugins.item', () => ctx.slots.register({
        name: 'plugins.item',
        id: 'memory',
        order: 35,
        label: () => t('title'),
        locale: 'settings.memory',
        inject: () => card.inject()
      }, MemoryCard))), 'ui-memory: page');
      try {
        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'memory-vault',
          order: 40,
          locale: 'settings.memory',
          label: () => '记忆库'
        }, MemoryVaultSection)), 'ui-memory: vault section');
      } catch {
        // older host without settings.section
      }

      // Promote the memory vault to a first-class sidebar panel, next to the
      // other plugin panels (e.g. QQ bot). Falls back silently on hosts whose
      // client bundle has no layout/page slots.
      try {
        ctx.inject(['layout'], (pageCtx) => {
          const pageSlots = pageCtx.slots;
          const layout = pageCtx.layout;
          if (!pageSlots || !layout) return undefined;
          const stopMain = pageSlots.inject('main', () => pageSlots.register({
            name: 'main',
            key: 'memory-vault'
          }, MemoryVaultPage));
          const stopSidebar = pageSlots.inject('sidebar.panellist', () => pageSlots.register({
            name: 'sidebar.panellist',
            id: 'memory-vault',
            order: 11,
            label: '记忆库'
          }, MemoryVaultIcon));
          return () => {
            stopSidebar();
            stopMain();
          };
        });
      } catch {
        // older host without layout/page slots
      }
    }

    return { inject: INJECT, apply };
  }
});
