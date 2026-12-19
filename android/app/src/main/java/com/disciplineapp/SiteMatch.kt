package com.disciplineapp

/**
 * How a blocked-site entry matches a web address.
 *
 * Two kinds of entry:
 *  - A domain, like "youtube.com" (optionally with a path): that site and its subdomains.
 *  - A name only, like "piratebay": the name with any ending — piratebay.to,
 *    piratebay.org, www.piratebay.co.uk — for sites that keep moving domains.
 *    The name must be a whole part of the address, so "piratebay" does not
 *    block "notpiratebay.org", and is never the ending itself.
 */
object SiteMatch {

    private val NAME = Regex("^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$")

    /** The name of a name-only entry ("piratebay" or "piratebay.*"), else null. */
    fun nameOnly(entry: String): String? {
        val v = entry.trim().lowercase().removeSuffix(".*")
        return if (NAME.matches(v)) v else null
    }

    /** The host in an address or URL-bar text ("https://www.x.to/a" → "www.x.to"), or null if it isn't one. */
    fun hostOf(text: String): String? {
        val v = text.trim().lowercase()
        if (v.isEmpty() || v.any { it.isWhitespace() }) return null
        val host = v.substringAfter("://").substringBefore('/').substringBefore('?')
            .substringBefore('#').substringAfterLast('@').substringBefore(':').trimEnd('.')
        return host.takeIf { it.contains('.') }
    }

    /** True when [host] carries [name] as one of its parts before the ending. */
    fun hostHasName(host: String, name: String): Boolean =
        host.trimEnd('.').lowercase().split('.').dropLast(1).contains(name)
}
