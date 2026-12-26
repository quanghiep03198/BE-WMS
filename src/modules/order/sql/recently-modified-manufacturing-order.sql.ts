export default /* SQL */ `
WITH     CTE_RECENT_MO
AS       (SELECT DISTINCT mo_no
          FROM   DV_SERVER_ERP.wuerp_vnrd.dbo.ta_manufacturmst
          WHERE  cofactory_code = @0
                 AND (created >= DATEADD(DAY, -1, GETDATE())
                      OR updated >= DATEADD(DAY, -1, GETDATE()))),
         CTE_RECENT_MO_SIZE_RUN
AS       (SELECT   mfs.mo_no,
                   wuerp_vnrd.dbo.NORMALIZE_SIZE_NUMBER(sr.size_numcode) AS size_numcode,
                   SUM(sr.size_qty) AS size_qty
          FROM     DV_SERVER_ERP.wuerp_vnrd.dbo.ta_manufactursizerun AS mfs
                   CROSS APPLY (VALUES ([size_numcode01], [size_qty01]), ([size_numcode02], [size_qty02]), ([size_numcode03], [size_qty03]), ([size_numcode04], [size_qty04]), ([size_numcode05], [size_qty05]), ([size_numcode06], [size_qty06]), ([size_numcode07], [size_qty07]), ([size_numcode08], [size_qty08]), ([size_numcode09], [size_qty09]), ([size_numcode10], [size_qty10]), ([size_numcode11], [size_qty11]), ([size_numcode12], [size_qty12]), ([size_numcode13], [size_qty13]), ([size_numcode14], [size_qty14]), ([size_numcode15], [size_qty15]), ([size_numcode16], [size_qty16]), ([size_numcode17], [size_qty17]), ([size_numcode18], [size_qty18]), ([size_numcode19], [size_qty19]), ([size_numcode20], [size_qty20]), ([size_numcode21], [size_qty21]), ([size_numcode22], [size_qty22]), ([size_numcode23], [size_qty23]), ([size_numcode24], [size_qty24]), ([size_numcode25], [size_qty25]), ([size_numcode26], [size_qty26]), ([size_numcode27], [size_qty27]), ([size_numcode28], [size_qty28]), ([size_numcode29], [size_qty29]), ([size_numcode30], [size_qty30]), ([size_numcode31], [size_qty31]), ([size_numcode32], [size_qty32]), ([size_numcode33], [size_qty33]), ([size_numcode34], [size_qty34]), ([size_numcode35], [size_qty35]), ([size_numcode36], [size_qty36]), ([size_numcode37], [size_qty37]), ([size_numcode38], [size_qty38]), ([size_numcode39], [size_qty39]), ([size_numcode40], [size_qty40])) AS sr([size_numcode], [size_qty])
          WHERE    mfs.mo_no IN (SELECT mo_no
                                 FROM   CTE_RECENT_MO)
                   AND sr.size_qty > 0
          GROUP BY mfs.mo_no, wuerp_vnrd.dbo.NORMALIZE_SIZE_NUMBER(sr.size_numcode)),
         CTE_RECENT_MO_SIZE_LEDGER
AS       (SELECT   mo_no,
                   CONCAT('{', STRING_AGG(CONCAT('"', size_numcode, '":{', '"order_qty":', CAST (size_qty AS INT), '}'), ',') WITHIN GROUP (ORDER BY CAST (size_numcode AS FLOAT) ASC), '}') AS size_ledger
          FROM     CTE_RECENT_MO_SIZE_RUN
          GROUP BY mo_no)
SELECT   mf.mo_no AS mo_no,
         CAST (mf.mo_totalqty AS INT) AS order_qty,
         br.brand_name AS brand_name,
         sf.shoestyle_codefactory AS factory_shoes_style,
         CONCAT(sf.shoestyle_codecust, '/', sf.shoestyle_namecust) AS cust_shoes_style,
         prd.color_sn AS color_sn,
         mf.cofactory_code AS factory_code_produce,
         ISNULL(msl.size_ledger, '[]') AS size_ledger,
         mf.created,
         mf.updated
FROM     DV_SERVER_ERP.wuerp_vnrd.dbo.ta_manufacturmst AS mf
         INNER JOIN
         DV_SERVER_ERP.wuerp_vnrd.dbo.ta_productmst AS prd
         ON prd.mat_code = mf.mat_code
            AND prd.isactive = 'Y'
         INNER JOIN
         DV_SERVER_ERP.wuerp_vnrd.dbo.ta_shoefactorymst AS sf
         ON sf.shoestyle_systemcodefty = prd.shoestyle_systemcodefty
            AND sf.isactive = 'Y'
         INNER JOIN
         DV_SERVER_ERP.wuerp_vnrd.dbo.ta_brand AS br
         ON br.custbrand_id = prd.custbrand_id
         INNER JOIN
         CTE_RECENT_MO_SIZE_LEDGER AS msl
         ON msl.mo_no = mf.mo_no
         INNER JOIN
         CTE_RECENT_MO AS rm
         ON rm.mo_no = mf.mo_no
WHERE    mf.isactive = 'Y'
         AND br.brand_code = 'UG'
         AND (mf.created >= DATEADD(DAY, -1, GETDATE())
              OR mf.updated >= DATEADD(DAY, -1, GETDATE()))
ORDER BY mf.created DESC;
`
