# Bird's view

Claude Code の会話の横に、今の状況を短くまとめて出す細いペイン。久しぶりに戻ったセッションでも、どこまで進んだか、何を聞かれているかがすぐ分かります。

![会話の右に並んだペイン](pane.svg)

- **now** 今どこまで進んだか
- **ask** あなたの返事を待っている質問
- **goal / next / done** 目的、次の一歩、決まったこと

## 入れ方

Claude Code 2.1.340 以降で:

```
/plugin marketplace add ist-j-ichikawa/birds-view
/plugin install birds-view@birds-view
```

起動し直すと使えます。

## 更新

自動で更新するには、`/plugin` の **Marketplaces** で `birds-view` を選び、自動更新（auto-update）をオンにします。最初はオフです。

手動なら、ターミナルで:

```
claude plugin marketplace update birds-view
claude plugin update birds-view@birds-view
```

どちらも、起動し直すと新しい版になります。

## 使い方

- `/bv` で開け閉め。デスクトップと全画面のターミナルでは自動で開きます。クラウドのセッションでは、`/bv` で開くまで出ません。
- 会話がひと段落すると自動でまとめ直します。すぐ更新したいときは `refresh`。
- まとめはセッションと同じモデルが書くので、自分の利用枠を使います。`$` はその見積もりです。

MIT License
