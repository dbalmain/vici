regex = ~r/a+b/i
regex_escape = ~r/a\/b/
paren = ~s(with [brackets] and #{interp})
curly = ~w{one two three}a
square = ~s[square]
angle = ~s<angle>
bar = ~s|bar|
double = ~s"double"
single = ~s'single'
heredoc_sigil = ~s"""
  heredoc sigil
  """
raw_paren = ~S(no #{interp} here)
raw_curly = ~S{raw}
raw_square = ~S[raw]
raw_angle = ~S<raw>
raw_bar = ~S|raw \| bar|
raw_slash = ~S/raw/
raw_double = ~S"raw \" double"
raw_single = ~S'raw'
raw_heredoc = ~S"""
  raw heredoc
  """
raw_single_heredoc = ~S'''
  raw single heredoc
  '''
date = ~D[2026-11-30]
custom = ~x/custom/

page = ~H"""
<p>#{@name}</p>
"""
html = ~HTML"""
<b>bold</b>
"""
json = ~JSON"{\"a\": 1}"
