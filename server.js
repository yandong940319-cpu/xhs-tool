const express = require('express');
const path = require('path');
const app = express();
const PORT = 3000;

const publishModule = require('./publish');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// DeepSeek API call
async function callDeepSeek(messages, onChunk) {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error('未设置 DEEPSEEK_API_KEY 环境变量');

  const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: messages,
      temperature: 0.7,
      max_tokens: 4000,
      stream: true,
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`API Error ${response.status}: ${err}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data: ')) continue;
      const data = trimmed.slice(6);
      if (data === '[DONE]') return;

      try {
        const json = JSON.parse(data);
        const content = json.choices?.[0]?.delta?.content || '';
        if (content) onChunk(content);
      } catch { /* skip malformed */ }
    }
  }
}

// 生成小红书内容 API
app.post('/api/generate', async (req, res) => {
  const { keywords, titleTemplate, structTemplate, contentType } = req.body;

  if (!keywords || keywords.trim() === '') {
    return res.status(400).json({ error: '请输入关键词' });
  }

  const lengthGuide = contentType === 'short'
    ? '短文（150字以内）'
    : '长文（300-400字）';

  const titleGuide = titleTemplate
    ? `标题需参考以下模板风格：${titleTemplate}`
    : '标题要有吸引力，使用emoji，带数字或悬念感';

  const structGuide = structTemplate
    ? `正文结构参考：${structTemplate}`
    : '正文采用 痛点→经历→解决方案→真实感→总结 结构';

  const systemPrompt = `你是一位顶级的小红书爆款内容创作者，同时也是标题党专家、情绪营销专家、女性用户心理专家。你的目标不是写文章，而是提高点击率、停留时长、收藏率、评论互动、转发率和涨粉率。

小红书用户特点：情绪驱动、结果导向、喜欢真实感、喜欢"亲测"、"避坑"、"低成本变好"、"普通人逆袭"。

内容必须：强口语化、强真实感、强情绪感、强场景感、强生活化。绝对禁止：AI腔、官方语气、长篇大论、教科书表达。

标题规则：强情绪、强结果、强冲突、强好奇、强代入感，18~28字最佳。

正文开头3句内必须抓人，用痛点或情绪制造代入感。采用口语词、情绪词、短句和emoji。

必须主动降低AI感：故意不完美、插入口语、插入生活碎片、增加主观情绪、不要太工整。

必须引导互动：收藏引导、评论引导。`;

  const userPrompt = `请根据以下要求创作一篇小红书爆款内容：

关键词：${keywords}
字数：${lengthGuide}
${titleGuide}
${structGuide}

请严格按照以下12个部分的格式输出：

# 爆款标题（10个）

（列出10个不同风格的爆款标题）

# 推荐标题（1个）

（从上面10个中选一个最佳）

# 封面文案（3个）

（3句封面文案）

# 正文内容

（完整的小红书风格正文）

# SEO关键词

-
-
-

# 推荐标签

#
#
#

# 评论区引导

（引导读者评论互动）

# 收藏引导

（引导读者收藏）

# 转化引导

（如涉及商品/服务的自然转化引导）

# 爆点分析

1.
2.
3.

# AI味降级说明

1.
2.
3.`;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  try {
    await callDeepSeek(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      (chunk) => {
        res.write(`data: ${JSON.stringify({ text: chunk })}\n\n`);
      }
    );
    res.write('data: [DONE]\n\n');
    res.end();
  } catch (error) {
    console.error('API Error:', error);
    res.write(`data: ${JSON.stringify({ error: error.message })}\n\n`);
    res.end();
  }
});

// ── 发布相关 API ─────────────────────────────────────────────────

// 检查登录状态
app.get('/api/publish/status', (req, res) => {
  res.json({ loggedIn: publishModule.hasValidState() });
});

// 登录（SSE 流式输出日志）
app.get('/api/publish/login', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendLog = (msg) => {
    res.write(`data: ${JSON.stringify({ log: msg })}\n\n`);
  };

  try {
    const result = await publishModule.login(sendLog);
    res.write(`data: ${JSON.stringify({ done: true, success: result })}\n\n`);
    res.end();
  } catch (e) {
    res.write(`data: ${JSON.stringify({ error: e.message })}\n\n`);
    res.end();
  }
});

// 发布笔记（SSE 流式输出日志）
app.post('/api/publish', async (req, res) => {
  const { title, content, tags, keywords, coverStyle } = req.body;
  if (!title || !content) {
    return res.status(400).json({ success: false, message: '标题和内容不能为空' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendLog = (msg) => {
    res.write(`data: ${JSON.stringify({ log: msg })}\n\n`);
  };

  try {
    const result = await publishModule.publishNote({ title, content, tags, keywords, coverStyle, onLog: sendLog });
    res.write(`data: ${JSON.stringify({ done: true, ...result })}\n\n`);
    res.end();
  } catch (e) {
    res.write(`data: ${JSON.stringify({ error: e.message })}\n\n`);
    res.end();
  }
});

app.listen(PORT, () => {
  console.log(`\n✅ 小红书爆款内容生成器已启动！`);
  console.log(`🌐 访问地址: http://localhost:${PORT}`);
  console.log(`🔑 使用 DEEPSEEK_API_KEY 环境变量配置密钥\n`);
});
