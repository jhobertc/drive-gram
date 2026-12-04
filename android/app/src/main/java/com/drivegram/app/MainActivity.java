package com.drivegram.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.widget.FrameLayout;

import java.util.ArrayList;
import java.util.List;

/**
 * Tela do Drive Gram: mostra o WebView do Nucleo (o motor continua vivo quando a tela fecha).
 * O WebView fica dentro de uma caixa que respeita as barras do sistema (status em cima, navegação embaixo,
 * entalhe/câmera): cada celular informa o tamanho delas (insets) e a caixa reserva esse espaço.
 */
public class MainActivity extends Activity {
    static final int ESCOLHER = 1;
    static final int ESCOLHER_ENVIO = 3;

    private FrameLayout caixa;
    private Nucleo n;

    @Override
    protected void onCreate(Bundle salvo) {
        super.onCreate(salvo);
        n = Nucleo.obter(this);
        n.ctx.setBaseContext(this); // teclado, seleção de texto etc. precisam de uma Activity
        n.tela = this;
        if (n.web.getParent() != null) ((ViewGroup) n.web.getParent()).removeView(n.web);
        caixa = new FrameLayout(this);
        caixa.addView(n.web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(caixa);
        aplicarTema();
        if (receber(getIntent())) n.web.evaluateJavascript("window.aoCompartilhar && window.aoCompartilhar()", null);
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 2); // aviso de envio em 2º plano
    }

    @Override
    protected void onDestroy() {
        if (n.tela == this) { n.tela = null; n.ctx.setBaseContext(getApplicationContext()); }
        caixa.removeView(n.web);
        super.onDestroy();
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        if (receber(i)) n.web.evaluateJavascript("window.aoCompartilhar && window.aoCompartilhar()", null);
    }

    /** Arquivos enviados por "Compartilhar" de outro app. */
    private boolean receber(Intent i) {
        if (i == null) return false;
        List<Uri> novos = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(i.getAction())) {
            Uri u = i.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) novos.add(u);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(i.getAction())) {
            ArrayList<Uri> us = i.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (us != null) novos.addAll(us);
        }
        if (novos.isEmpty()) return false;
        synchronized (n.compartilhados) { n.compartilhados.clear(); n.compartilhados.addAll(novos); }
        return true;
    }

    /** Segue o tema do sistema (claro/escuro) e reserva o espaço das barras do sistema em qualquer celular. */
    @SuppressWarnings("deprecation")
    private void aplicarTema() {
        boolean escuro = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int fundo = escuro ? Color.parseColor("#0E1621") : Color.parseColor("#F4F6F9"); // = --fundo do style.css
        int barra = escuro ? Color.parseColor("#17212B") : Color.WHITE;                 // = --sup (abas embaixo)
        n.web.setBackgroundColor(fundo);
        caixa.setBackgroundColor(fundo);
        getWindow().setStatusBarColor(fundo);
        getWindow().setNavigationBarColor(barra);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            int claras = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (c != null) c.setSystemBarsAppearance(escuro ? 0 : claras, claras);
        } else {
            getWindow().getDecorView().setSystemUiVisibility(escuro ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
        final int corBarra = barra;
        caixa.setOnApplyWindowInsetsListener((v, in) -> {
            int l, t, r, b, ime;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets x = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                android.graphics.Insets k = in.getInsets(WindowInsets.Type.ime());
                l = x.left; t = x.top; r = x.right; b = Math.max(x.bottom, k.bottom); ime = k.bottom;
            } else {
                l = in.getSystemWindowInsetLeft(); t = in.getSystemWindowInsetTop(); r = in.getSystemWindowInsetRight(); b = in.getSystemWindowInsetBottom(); ime = 0;
            }
            v.setPadding(l, t, r, b);
            // faixa embaixo (atrás dos botões/gestos) com a cor das abas; com teclado aberto, a cor do fundo
            v.setBackgroundColor(ime > 0 ? fundo : corBarra);
            return WindowInsets.CONSUMED;
        });
        caixa.requestApplyInsets();
    }

    @Override
    public void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        aplicarTema();
    }

    @Override
    protected void onActivityResult(int req, int res, Intent dados) {
        super.onActivityResult(req, res, dados);
        if (req == ESCOLHER_ENVIO) {
            List<Uri> us = new ArrayList<>();
            if (res == RESULT_OK && dados != null) {
                if (dados.getClipData() != null) for (int i = 0; i < dados.getClipData().getItemCount(); i++) us.add(dados.getClipData().getItemAt(i).getUri());
                else if (dados.getData() != null) us.add(dados.getData());
            }
            if (us.isEmpty()) return;
            String lista = n.registrarEscolhidos(us);
            n.web.evaluateJavascript("window.aoEscolher && window.aoEscolher(" + lista + ")", null);
            return;
        }
        if (req != ESCOLHER || n.escolhendo == null) return;
        Uri[] uris = null;
        if (res == RESULT_OK && dados != null) {
            if (dados.getClipData() != null) {
                int k = dados.getClipData().getItemCount();
                uris = new Uri[k];
                for (int i = 0; i < k; i++) uris[i] = dados.getClipData().getItemAt(i).getUri();
            } else if (dados.getData() != null) {
                uris = new Uri[] { dados.getData() };
            }
        }
        n.escolhendo.onReceiveValue(uris);
        n.escolhendo = null;
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        n.web.evaluateJavascript("window.voltar ? window.voltar() : false", (r) -> {
            if (!"true".equals(r)) moveTaskToBack(true); // fica rodando: envios continuam
        });
    }
}
