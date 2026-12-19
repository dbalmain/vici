/* plain */ /** doc */ /***/ /**/
/* nested /* twice /* thrice */ */ still */
/* stars ** and / slashes */ /* end with star **/
var a = 'x\'y $a ${a} \\';
var b = r'raw \n $a \ end';
var c = "unclosed
var d = '''multi
line $a''';
var e = r"""raw \ multi
""";
var f = '';
var g = "$a$a";
/* unterminated comment at end of file
