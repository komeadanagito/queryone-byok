//! Renders native workspace search with stable row indexes and lazy composition.
package com.queryone.nativeapp

import android.content.Context
import androidx.activity.ComponentDialog
import androidx.compose.ui.platform.ComposeView
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp

internal fun matches(rows: List<String>, query: String): List<Int> {
    val text = query.trim()
    return rows.indices.filter { rows[it].contains(text, ignoreCase = true) }
}

fun showWorkspaceSearch(context: Context, rows: List<String>, hint: String, complete: (Int) -> Unit) {
    val dialog = ComponentDialog(context)
    var result = -1
    dialog.setOnDismissListener { complete(result) }
    fun select(index: Int) {
        result = index
        dialog.dismiss()
    }
    val content = ComposeView(context)
    dialog.setContentView(content)
    content.setContent {
        MaterialTheme {
            var query by remember { mutableStateOf("") }
            val visible = remember(query) { matches(rows, query) }
            val focus = remember { FocusRequester() }
            Surface(Modifier.fillMaxSize()) {
                Column(Modifier.safeDrawingPadding().imePadding().padding(12.dp)) {
                    OutlinedTextField(
                        value = query, onValueChange = { query = it },
                        placeholder = { Text(hint) }, singleLine = true,
                        modifier = Modifier.fillMaxWidth().focusRequester(focus),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { visible.firstOrNull()?.let(::select) })
                    )
                    LazyColumn(Modifier.weight(1f)) {
                        items(visible, key = { it }) { index ->
                            Text(rows[index], Modifier.fillMaxWidth().clickable { select(index) }.padding(16.dp))
                        }
                    }
                    TextButton(onClick = { dialog.dismiss() }) { Text(context.getString(android.R.string.cancel)) }
                }
            }
            LaunchedEffect(Unit) { focus.requestFocus() }
        }
    }
    dialog.show()
    dialog.window?.setLayout(-1, -1)
}
