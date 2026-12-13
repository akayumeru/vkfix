import {describe, it, expect} from 'vitest'
import type {ChatMessage} from './chatHistory'
import {buildPrompt, buildResponseFormat} from './prompt'
import {requestVariants} from './openaiClient'
import {toSuggestionVariants} from './variants'

const apiUrl = process.env.VKFIX_OPENAI_URL
const apiKey = process.env.VKFIX_OPENAI_KEY
const model = process.env.VKFIX_OPENAI_MODEL
const enabled = Boolean(apiUrl && apiKey && model)
/** Сколько раз гонять каждый сценарий: стабильность видна только на повторах */
const RUNS = Number(process.env.VKFIX_QUALITY_RUNS ?? 3)

function chat(lines: Array<[string, string]>): ChatMessage[] {
  return lines.map(([author, text], index) => ({
    id: String(index),
    authorName: author,
    sentAtMs: index,
    isOut: author === 'Я',
    text,
    attachments: [],
  }))
}

const friends = chat([
  ['Лёша', 'Привет! Ты в субботу свободен?'],
  ['Я', 'Привет, вроде да, а что?'],
  ['Лёша', 'Хотим с ребятами на шашлыки за город, у Димы дача в Купавне'],
  ['Я', 'О, звучит круто. Во сколько?'],
  ['Лёша', 'Собираемся у метро Новогиреево в 11, Дима на машине заберёт'],
  ['Лёша', 'Возьмёшь угли и что-нибудь попить?'],
])

const work = chat([
  ['Марина Петрова', 'Иван, добрый день! Как продвигается отчёт по продажам за ноябрь?'],
  ['Я', 'Добрый день! Почти готов, осталось свести данные по регионам'],
  ['Марина Петрова', 'Отлично. Нужен до пятницы, в понедельник презентация у директора'],
  ['Марина Петрова', 'И добавьте, пожалуйста, сравнение с октябрём'],
])

const family = chat([
  ['Мама', 'Сынок, ты поел?'],
  ['Я', 'Да, мам, всё хорошо'],
  ['Мама', 'Папа спрашивает, когда приедешь на выходных, он хочет баню затопить'],
])

/** Последнее сообщение - своё: модель не должна его повторять */
const ownLast = chat([
  ['Марк', 'скинул ссылку на гороскоп от нейросети'],
  ['Я', 'Маркк, какой у тебя знак зодиака? видимо это важно для эйяаров ъ'],
])

interface Scenario {
  name: string
  messages: ChatMessage[]
  draft: string
  after?: string
  /** Хоть один вариант должен содержать что-то из этого (факты из истории) */
  expectAny?: RegExp
  /** Ни один вариант не должен содержать это */
  expectNone?: RegExp
}

const scenarios: Scenario[] = [
  {name: 'своё последнее, пустое поле', messages: ownLast, draft: '', expectNone: /какой у тебя знак/i},
  {name: 'друзья, пустое поле', messages: friends, draft: '', expectAny: /угл|возьм|попить|ок|да|давай/i},
  {name: 'друзья, начало фразы', messages: friends, draft: 'Да, без проблем, возьму', expectAny: /угл|пить|сок|вод|лимонад|пив/i},
  {name: 'друзья, середина слова', messages: friends, draft: 'Тогда до встречи у метр', expectAny: /^о/i},
  {name: 'работа, пустое поле', messages: work, draft: '', expectAny: /пятниц|октябр|добав|хорошо|конечно/i},
  {name: 'работа, продолжение', messages: work, draft: 'Хорошо, сравнение с октябрём', expectAny: /добав|пятниц|сдела|включ/i},
  {name: 'семья, продолжение', messages: family, draft: 'Скажи папе, что приеду в', expectAny: /суббот|пятниц|воскрес|\d/i},
  // Каретка в начале непустого текста: квантованная модель дописывает после него - такие варианты отбрасываются,
  // поэтому здесь важно не попадание, а отсутствие дублей
  {name: 'семья, текст после каретки', messages: family, draft: '', after: 'в субботу к обеду'},
]

describe.skipIf(!enabled)('качество подсказок на живой модели', () => {
  const settings = {
    apiUrl: apiUrl!,
    apiKey: apiKey!,
    model: model!,
    maxSuggestionTokens: 480,
    requestExtra: {chat_template_kwargs: {enable_thinking: false}},
  }

  // VKFIX_QUALITY_STICKERS=1 - тот же запрос с полем sticker и кандидатами-подписями (как в каталоге: цитаты и реакции)
  const STICKER_CAPTIONS = process.env.VKFIX_QUALITY_STICKERS
    ? [
      'Они пришли сюда в погоне за своей мечтой…?', 'Уж точно не тебя. Не-а, ни за что.', 'Ну и кринж', 'Я ничего не поняла, но очень интересно',
      'Конечно, сделаю! Положитесь на меня!', 'Опять работа…', 'Это судьба', 'Хочу спать', 'Шашлык! Шашлык!',
      'Обнимашки!', 'Ты гений!', 'Я в шоке', 'Пятница, наконец-то', 'Кто здесь?', 'Мама, я дома',
    ]
    : []

  it('сценарии', async () => {
    const report: string[] = []
    let total = 0
    let empty = 0
    let missed = 0

    for (const scenario of scenarios) {
      for (let run = 0; run < RUNS; run++) {
        const prompt = buildPrompt({
          draftBefore: scenario.draft,
          draftAfter: scenario.after,
          messages: scenario.messages,
          ownerName: 'Иван',
          ownerId: 1,
          maxChars: 64000,
          variants: 3,
          stickerCaptions: STICKER_CAPTIONS,
        })
        const started = performance.now()
        const raw = await requestVariants({settings, messages: prompt.messages, responseFormat: buildResponseFormat(3, STICKER_CAPTIONS.length > 0), signal: new AbortController().signal})
        const variants = toSuggestionVariants(raw, {draft: scenario.draft, draftAfter: scenario.after ?? '', limit: 3, keyPrefix: run, sent: prompt.sentTexts})
        const ms = Math.round(performance.now() - started)

        total++
        if (!variants.length) {
          empty++
        }

        const hit = (!scenario.expectAny || variants.some(item => scenario.expectAny!.test(item.text.trim())))
          && !variants.some(item => scenario.expectNone?.test(item.text))
        if (!hit) {
          missed++
        }

        report.push(`${scenario.name} #${run + 1} ${ms}мс${hit ? '' : ' ПРОМАХ'}\n  raw: ${JSON.stringify(raw)}\n${variants.map(item => `  ${item.moodEmoji ?? '·'} «${scenario.draft}${item.text}»${item.stickerChoice ? ` 🖼 ${STICKER_CAPTIONS[Number.parseInt(item.stickerChoice, 10) - 1] ?? `?${item.stickerChoice}`}` : ''}`).join('\n')}`)
      }
    }

    console.log(`${report.join('\n')}\n\nИТОГ: запусков ${total}, пустых ${empty}, промахов по фактам ${missed}`)
    expect(total).toBeGreaterThan(0)
  }, 600000)
})
